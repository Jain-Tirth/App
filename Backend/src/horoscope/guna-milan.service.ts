import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth.types';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { minimumValues, VISIBLE_FROM, VISIBLE_WHERE } from '../discovery/discovery-queries';
import { profileNotFound } from '../discovery/discovery.errors';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { computeGunaMilan, type GunaMilanResult, type MatchChart } from './guna-milan';
import { GUNA_MILAN_ENGINE_VERSION } from './guna-milan.tables';

export const GUNA_MILAN_FLAG = 'horoscope.gunaMilan.enabled';
const CACHE_DAYS = 30;
export const GUNA_MILAN_DISCLAIMER =
  'Guna Milan is a traditional aid, not a decision-maker. Many happy couples have low scores; please talk to your family and pandit.';

export type MatchView =
  | { enabled: false }
  | { enabled: true; available: false; missing: 'yours' | 'theirs' }
  | { enabled: true; available: true; locked: true }
  | { enabled: true; available: true; locked: false; result: GunaMilanResult; disclaimer: string };

interface ChartRow {
  gender: string | null;
  rashi: MatchChart['rashi'] | null;
  nakshatra: MatchChart['nakshatra'] | null;
  pada: number | null;
  accuracy: MatchChart['birthTimeAccuracy'];
  manglik: MatchChart['manglik'];
  visibility?: string | null;
}

const CHART_COLUMNS = `u."gender"::text AS "gender", ho."rashi", ho."nakshatra", ho."nakshatraPada" AS "pada",
  ho."birthTimeAccuracy" AS "accuracy", pr."manglik"::text AS "manglik"`;

/** Guna Milan between the viewer and another member (spec/07 section 4), behind a flag until the tables are signed. */
@Injectable()
export class GunaMilanService {
  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementsService,
  ) {}

  async enabled(): Promise<boolean> {
    const row = (await this.db.query<{ value: unknown }>(`SELECT value FROM "AppSettings" WHERE key = $1`, [GUNA_MILAN_FLAG])).rows[0];
    return row?.value === true;
  }

  async match(user: AuthenticatedUser, profileRef: string): Promise<MatchView> {
    if (!(await this.enabled())) return { enabled: false };

    const theirs = (
      await this.db.query<ChartRow>(
        `SELECT ${CHART_COLUMNS}, ho."visibility"
           FROM ${VISIBLE_FROM}
           LEFT JOIN "ProfileHoroscope" ho ON ho."profileId" = p."id"
           LEFT JOIN "ProfileReligious" pr ON pr."profileId" = p."id"
          WHERE ${VISIBLE_WHERE}
            AND p."profileRef" = $4`,
        [...minimumValues(user.sub, env.ageMinimums), profileRef],
      )
    ).rows[0];
    if (!theirs) throw profileNotFound();

    const mine = (
      await this.db.query<ChartRow>(
        `SELECT ${CHART_COLUMNS}
           FROM "Users" u JOIN "Profiles" p ON p."userId" = u."id"
           LEFT JOIN "ProfileHoroscope" ho ON ho."profileId" = p."id"
           LEFT JOIN "ProfileReligious" pr ON pr."profileId" = p."id"
          WHERE u."id" = $1`,
        [user.sub],
      )
    ).rows[0];

    if (!mine?.rashi || !mine.nakshatra) return { enabled: true, available: false, missing: 'yours' };
    if (!theirs.rashi || !theirs.nakshatra) return { enabled: true, available: false, missing: 'theirs' };

    const open = theirs.visibility === 'public' || (await this.entitlements.can(user.sub, 'horoscope.full'));
    if (!open) return { enabled: true, available: true, locked: true };

    // The woman is the bride and the man the groom, so both members see the same score.
    const [bride, groom] = mine.gender === 'female' ? [mine, theirs] : [theirs, mine];
    const result = await this.cached(this.toChart(bride), this.toChart(groom));
    return { enabled: true, available: true, locked: false, result, disclaimer: GUNA_MILAN_DISCLAIMER };
  }

  private toChart(row: ChartRow): MatchChart {
    return {
      rashi: row.rashi as MatchChart['rashi'],
      nakshatra: row.nakshatra as MatchChart['nakshatra'],
      pada: row.pada,
      birthTimeAccuracy: row.accuracy ?? null,
      manglik: row.manglik ?? null,
    };
  }

  /** Cached by the ordered pair of chart fingerprints plus engine version; a changed chart is a new key. */
  private async cached(bride: MatchChart, groom: MatchChart): Promise<GunaMilanResult> {
    const key = createHash('sha256').update(JSON.stringify([GUNA_MILAN_ENGINE_VERSION, bride, groom])).digest('hex');
    const hit = (
      await this.db.query<{ result: GunaMilanResult }>(
        `SELECT "result" FROM "GunaMilanCache" WHERE "cacheKey" = $1 AND "computedAt" > now() - make_interval(days => $2)`,
        [key, CACHE_DAYS],
      )
    ).rows[0];
    if (hit) return hit.result;

    const result = computeGunaMilan(bride, groom);
    await this.db.query(
      `INSERT INTO "GunaMilanCache" ("cacheKey", "engineVersion", "result", "computedAt") VALUES ($1, $2, $3::jsonb, now())
       ON CONFLICT ("cacheKey") DO UPDATE SET "result" = EXCLUDED."result", "computedAt" = now()`,
      [key, GUNA_MILAN_ENGINE_VERSION, JSON.stringify(result)],
    );
    return result;
  }
}
