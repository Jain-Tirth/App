import { HttpStatus, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types';
import { detectContact } from '../chat/chat-rules';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { minimumValues, VISIBLE_FROM, VISIBLE_WHERE } from '../discovery/discovery-queries';
import { profileNotFound } from '../discovery/discovery.errors';
import { EntitlementsService } from '../entitlements/entitlements.service';
import type { SaveHoroscopeDto } from './dto/save-horoscope.dto';
import { padaFitsSign, starFitsSign, type BirthTimeAccuracy, type ChartStyle, type HoroscopeVisibility, type Nakshatra, type Rashi } from './horoscope.codes';

type Dosh = 'yes' | 'no' | 'dontKnow' | null;

/** The member's own horoscope section (GET/PUT /profiles/me/horoscope). */
export interface OwnHoroscope {
  birthDate: string;
  birthCountry: string | null;
  birthState: string | null;
  birthCity: string | null;
  /** Private to the member: never part of ViewedHoroscope. */
  birthLatitude: number | null;
  birthLongitude: number | null;
  birthTimezone: string | null;
  birthTime: string | null;
  birthTimeAccuracy: BirthTimeAccuracy | null;
  rashi: Rashi | null;
  nakshatra: Nakshatra | null;
  nakshatraPada: number | null;
  /** From the religious section (step 2); edited there. */
  manglik: Dosh;
  dosh: Dosh;
  chartStyle: ChartStyle;
  matchMust: boolean;
  visibility: HoroscopeVisibility;
  source: 'manual' | 'uploaded' | 'computed' | null;
  janampatri: { contentType: string; uploadedAt: string } | null;
}

/** What another member sees. `locked` means details exist but need Prime or the owner's consent. */
export type ViewedHoroscope =
  | { available: false; matchMust: boolean }
  | { available: true; locked: true; matchMust: boolean }
  | ({ available: true; locked: false } & Omit<OwnHoroscope, 'visibility' | 'source' | 'janampatri' | 'birthLatitude' | 'birthLongitude' | 'birthTimezone'> & { janampatriAvailable: boolean });

const invalid = (code: string, message: string) => new ApiException(HttpStatus.BAD_REQUEST, code, message, null);

const SELECT_HOROSCOPE = `
  to_char(pp."dateOfBirth", 'YYYY-MM-DD') AS "birthDate",
  ho."birthPlaceCountry" AS "birthCountry", ho."birthState", ho."birthCity",
  ho."birthLatitude"::float8 AS "birthLatitude", ho."birthLongitude"::float8 AS "birthLongitude", ho."birthTimezone",
  to_char(ho."birthTime", 'HH24:MI') AS "birthTime", ho."birthTimeAccuracy",
  ho."rashi", ho."nakshatra", ho."nakshatraPada", pr."manglik"::text AS "manglik", pr."dosh"::text AS "dosh",
  COALESCE(ho."chartStyle", 'northIndian') AS "chartStyle", COALESCE(ho."matchMust", false) AS "matchMust",
  COALESCE(ho."visibility", 'premium') AS "visibility", ho."source",
  ho."janampatriContentType", to_char(ho."janampatriUploadedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "janampatriUploadedAt"`;

type HoroscopeRow = Omit<OwnHoroscope, 'janampatri'> & { janampatriContentType: string | null; janampatriUploadedAt: string | null };

function toOwn(row: HoroscopeRow): OwnHoroscope {
  const { janampatriContentType, janampatriUploadedAt, ...rest } = row;
  return { ...rest, janampatri: janampatriContentType && janampatriUploadedAt ? { contentType: janampatriContentType, uploadedAt: janampatriUploadedAt } : null };
}

/**
 * True when there is a horoscope to show: a rashi, nakshatra, birth time or janampatri.
 * A birth place on its own is not a horoscope, so it never earns the "Horoscope available" badge.
 */
function hasDetails(h: OwnHoroscope): boolean {
  return Boolean(h.rashi || h.nakshatra || h.birthTime || h.janampatri);
}

@Injectable()
export class HoroscopeService {
  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementsService,
  ) {}

  async getOwn(user: AuthenticatedUser): Promise<OwnHoroscope> {
    const result = await this.db.query<HoroscopeRow>(
      `SELECT ${SELECT_HOROSCOPE}
         FROM "Profiles" p
         JOIN "ProfilePersonal" pp ON pp."profileId" = p."id"
         LEFT JOIN "ProfileHoroscope" ho ON ho."profileId" = p."id"
         LEFT JOIN "ProfileReligious" pr ON pr."profileId" = p."id"
        WHERE p."userId" = $1`,
      [user.sub],
    );
    const row = result.rows[0];
    if (!row) throw new ApiException(HttpStatus.CONFLICT, 'PROFILE_INCOMPLETE', 'Save your personal details first.', null);
    return toOwn(row);
  }

  async saveOwn(user: AuthenticatedUser, dto: SaveHoroscopeDto): Promise<OwnHoroscope> {
    const text = (value?: string) => {
      const trimmed = value?.trim() ?? '';
      return trimmed === '' ? null : trimmed;
    };
    const birthCountry = text(dto.birthCountry);
    const birthState = text(dto.birthState);
    const birthCity = text(dto.birthCity);
    for (const [field, value] of [['birthCountry', birthCountry], ['birthState', birthState], ['birthCity', birthCity]] as const) {
      if (value && detectContact(value).length > 0) {
        throw invalid('HOROSCOPE_CONTACT_DETAILS', `${field} cannot contain phone numbers, emails or links.`);
      }
    }

    const birthLatitude = dto.birthLatitude ?? null;
    const birthLongitude = dto.birthLongitude ?? null;
    if ((birthLatitude === null) !== (birthLongitude === null)) {
      throw invalid('HOROSCOPE_PLACE_INCOMPLETE', 'Give both the latitude and the longitude of the birth place, or neither.');
    }
    const birthTimezone = text(dto.birthTimezone);
    if (birthTimezone) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: birthTimezone });
      } catch {
        throw invalid('HOROSCOPE_TIMEZONE_INVALID', 'That time zone is not recognised. Use a name like Asia/Kolkata.');
      }
    }

    const birthTime = dto.birthTime ?? null;
    const accuracy: BirthTimeAccuracy | null = dto.birthTimeAccuracy ?? (birthTime ? 'exact' : null);
    if (accuracy === 'unknown' && birthTime) {
      throw invalid('HOROSCOPE_TIME_UNKNOWN', 'Leave the birth time empty when it is not known.');
    }
    if (birthTime === null && (accuracy === 'exact' || accuracy === 'approximate')) {
      throw invalid('HOROSCOPE_TIME_REQUIRED', 'Enter the birth time, or mark it as not known.');
    }

    const rashi = dto.rashi ?? null;
    const nakshatra = dto.nakshatra ?? null;
    if (rashi && nakshatra && !starFitsSign(nakshatra, rashi)) {
      throw invalid('HOROSCOPE_STAR_SIGN_MISMATCH', 'That nakshatra does not fall in that rashi. Check both against the kundli.');
    }
    const pada = dto.nakshatraPada ?? null;
    if (pada !== null && !nakshatra) {
      throw invalid('HOROSCOPE_PADA_NEEDS_STAR', 'Choose the nakshatra before its pada.');
    }
    if (pada !== null && nakshatra && rashi && !padaFitsSign(nakshatra, pada, rashi)) {
      throw invalid('HOROSCOPE_STAR_SIGN_MISMATCH', 'That pada of the nakshatra does not fall in that rashi. Check both against the kundli.');
    }

    await this.db.transaction(async (client) => {
      const profile = await client.query(`SELECT "id" FROM "Profiles" WHERE "userId" = $1 FOR UPDATE`, [user.sub]);
      const profileId = profile.rows[0]?.id as string | undefined;
      if (!profileId) throw new ApiException(HttpStatus.CONFLICT, 'PROFILE_INCOMPLETE', 'Save your personal details first.', null);
      await client.query(
        `INSERT INTO "ProfileHoroscope" ("profileId", "birthPlaceCountry", "birthState", "birthCity", "birthTime", "birthTimeAccuracy",
                                         "rashi", "nakshatra", "chartStyle", "matchMust", "visibility", "source", "nakshatraPada",
                                         "birthLatitude", "birthLongitude", "birthTimezone", "updatedAt")
         VALUES ($1, $2, $3, $4, $5::time, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now())
         ON CONFLICT ("profileId") DO UPDATE SET
           "birthPlaceCountry" = EXCLUDED."birthPlaceCountry", "birthState" = EXCLUDED."birthState", "birthCity" = EXCLUDED."birthCity",
           "birthTime" = EXCLUDED."birthTime", "birthTimeAccuracy" = EXCLUDED."birthTimeAccuracy",
           "birthLatitude" = EXCLUDED."birthLatitude", "birthLongitude" = EXCLUDED."birthLongitude", "birthTimezone" = EXCLUDED."birthTimezone",
           "rashi" = EXCLUDED."rashi", "nakshatra" = EXCLUDED."nakshatra", "nakshatraPada" = EXCLUDED."nakshatraPada", "chartStyle" = EXCLUDED."chartStyle",
           "matchMust" = EXCLUDED."matchMust", "visibility" = EXCLUDED."visibility",
           "source" = CASE WHEN "ProfileHoroscope"."janampatriKey" IS NOT NULL THEN 'uploaded'
                           WHEN EXCLUDED."source" IS NULL THEN NULL ELSE 'manual' END,
           "updatedAt" = now()`,
        [profileId, birthCountry, birthState, birthCity, birthTime, accuracy, rashi, nakshatra,
         dto.chartStyle ?? 'northIndian', dto.matchMust ?? false, dto.visibility ?? 'premium',
         // Member-entered codes are 'manual'; nothing entered means no source. A stored janampatri keeps 'uploaded' (SQL).
         rashi === null && nakshatra === null ? null : 'manual', pada, birthLatitude, birthLongitude, birthTimezone],
      );
    });

    return this.getOwn(user);
  }

  /** Another member's horoscope, under the same visibility rules as the profile itself. */
  async view(user: AuthenticatedUser, profileRef: string): Promise<ViewedHoroscope> {
    const result = await this.db.query<HoroscopeRow>(
      `SELECT ${SELECT_HOROSCOPE}
         FROM ${VISIBLE_FROM}
         LEFT JOIN "ProfileHoroscope" ho ON ho."profileId" = p."id"
         LEFT JOIN "ProfileReligious" pr ON pr."profileId" = p."id"
        WHERE ${VISIBLE_WHERE}
          AND p."profileRef" = $4`,
      [...minimumValues(user.sub, env.ageMinimums), profileRef],
    );
    const row = result.rows[0];
    if (!row) throw profileNotFound();

    const own = toOwn(row);
    if (!hasDetails(own)) return { available: false, matchMust: own.matchMust };
    const open = own.visibility === 'public' || (await this.entitlements.can(user.sub, 'horoscope.full'));
    if (!open) return { available: true, locked: true, matchMust: own.matchMust };

    const { visibility: _visibility, source: _source, janampatri, birthLatitude: _lat, birthLongitude: _lon, birthTimezone: _tz, ...details } = own;
    return { available: true, locked: false, ...details, janampatriAvailable: janampatri !== null };
  }
}
