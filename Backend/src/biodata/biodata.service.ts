import { nakshatraName, rashiName } from '../horoscope/horoscope.codes';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { renderBiodata } from './biodata.renderer';
import { signShareToken, verifyShareToken } from './share-token';
import { FREE_TEMPLATE, type BiodataOptions, type BiodataSnapshot, type Language, type Template } from './biodata.types';

export const BIODATA_CLOCK = Symbol('BIODATA_CLOCK');
/** A member may build this many PDFs per hour (download, preview and share links all count). */
export const MAX_GENERATIONS_PER_HOUR = 30;
/** Share links last this long (spec/07 5.7). */
export const SHARE_DAYS = 7;
const DAY_MS = 86_400_000;

const unavailable = () =>
  new ApiException(HttpStatus.FORBIDDEN, 'BIODATA_NOT_AVAILABLE', 'Your biodata is available once your profile has been approved.');
const linkInvalid = () => new ApiException(HttpStatus.NOT_FOUND, 'BIODATA_LINK_INVALID', 'This link is not valid or has expired.');

@Injectable()
export class BiodataService {
  private readonly logger = new Logger(BiodataService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementsService,
    @Inject(BIODATA_CLOCK) private readonly clock: () => Date,
  ) {}

  async getPreferences(userId: string): Promise<BiodataOptions> {
    const result = await this.db.query(`SELECT template, language, "includeContact" FROM "BiodataPreferences" WHERE "userId" = $1`, [userId]);
    const row = result.rows[0];
    return row
      ? { template: row.template as Template, language: row.language as Language, includeContact: row.includeContact as boolean }
      : { template: FREE_TEMPLATE, language: 'en', includeContact: false };
  }

  async setPreferences(userId: string, change: Partial<BiodataOptions>): Promise<BiodataOptions> {
    const next = { ...(await this.getPreferences(userId)), ...stripUndefined(change) };
    await this.assertTemplateAllowed(userId, next.template);
    await this.db.query(
      `INSERT INTO "BiodataPreferences"("userId", template, language, "includeContact", "updatedAt") VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT ("userId") DO UPDATE SET template = EXCLUDED.template, language = EXCLUDED.language, "includeContact" = EXCLUDED."includeContact", "updatedAt" = EXCLUDED."updatedAt"`,
      [userId, next.template, next.language, next.includeContact, this.clock()],
    );
    return next;
  }

  /** The classic template is for everyone; the others are a Prime capability (free while billing is off). */
  private async assertTemplateAllowed(userId: string, template: Template): Promise<void> {
    if (template !== FREE_TEMPLATE) await this.entitlements.assert(userId, 'biodata.templates');
  }

  /** Preview and download are the same bytes: one function, one set of options. */
  async download(userId: string, overrides: Partial<BiodataOptions>): Promise<{ pdf: Buffer; filename: string }> {
    const options = { ...(await this.getPreferences(userId)), ...stripUndefined(overrides) };
    await this.assertTemplateAllowed(userId, options.template);
    const { pdf, profileRef } = await this.generate(userId, options, 'download');
    return { pdf, filename: `biodata-${profileRef}.pdf` };
  }

  async createShareLink(userId: string, overrides: Partial<BiodataOptions>): Promise<{ token: string; expiresAt: string }> {
    const options = { ...(await this.getPreferences(userId)), ...stripUndefined(overrides) };
    await this.assertTemplateAllowed(userId, options.template);
    await this.assertAvailable(userId);
    const expiresAt = this.clock().getTime() + SHARE_DAYS * DAY_MS;
    await this.db.query(
      `INSERT INTO "BiodataGenerations"("userId", channel, template, language, "includeContact", status, "durationMs", "createdAt") VALUES ($1,'share',$2,$3,$4,'ok',0,$5)`,
      [userId, options.template, options.language, options.includeContact, this.clock()],
    );
    return { token: signShareToken({ userId, options, expiresAt }, env.jwt.secret), expiresAt: new Date(expiresAt).toISOString() };
  }

  /** A forwarded link: no login, but signed, expiring, and always the member's current approved data. */
  async openShared(token: string): Promise<{ pdf: Buffer; filename: string }> {
    const payload = verifyShareToken(token, env.jwt.secret, this.clock().getTime());
    if (!payload) throw linkInvalid();
    try {
      const { pdf, profileRef } = await this.generate(payload.userId, payload.options, 'share');
      return { pdf, filename: `biodata-${profileRef}.pdf` };
    } catch (error) {
      // An unapproved, deleted or rate-limited member's link looks like any dead link.
      if (error instanceof ApiException && ['BIODATA_NOT_AVAILABLE', 'RATE_LIMITED'].includes(error.code)) throw linkInvalid();
      throw error;
    }
  }

  private async assertAvailable(userId: string): Promise<void> {
    const status = await this.db.query(
      `SELECT 1 FROM "Users" WHERE id = $1 AND "profileReviewStatus" = 'approved' AND "accountStatus" = 'active' AND "deletionRequestedAt" IS NULL AND "hiddenForReportsAt" IS NULL`,
      [userId],
    );
    if (!status.rows[0]) throw unavailable();
  }

  private async generate(userId: string, options: BiodataOptions, channel: 'download' | 'share'): Promise<{ pdf: Buffer; profileRef: string }> {
    const now = this.clock();
    await this.assertAvailable(userId);
    const recent = await this.db.query(`SELECT count(*)::int AS n FROM "BiodataGenerations" WHERE "userId" = $1 AND "createdAt" > $2 AND channel = $3`, [
      userId,
      new Date(now.getTime() - 3_600_000),
      channel,
    ]);
    if (recent.rows[0].n >= MAX_GENERATIONS_PER_HOUR) {
      throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', 'Too many biodata requests. Please try again later.', null, { 'Retry-After': '3600' });
    }
    const started = Date.now();
    try {
      const snapshot = await this.snapshot(userId, options.includeContact, now);
      const result = await renderBiodata(snapshot, options, now);
      await this.record(userId, channel, options, 'ok', Date.now() - started, result.pdf.length, now);
      return { pdf: result.pdf, profileRef: snapshot.profileRef };
    } catch (error) {
      await this.record(userId, channel, options, 'failed', Date.now() - started, null, now);
      this.logger.error(`Biodata generation failed: ${error instanceof Error ? error.message : 'unknown'}`);
      if (error instanceof ApiException) throw error;
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'BIODATA_UNAVAILABLE', 'Your biodata could not be prepared right now. Please try again in a moment.');
    }
  }

  private async record(userId: string, channel: string, options: BiodataOptions, status: 'ok' | 'failed', ms: number, bytes: number | null, now: Date): Promise<void> {
    await this.db.query(
      `INSERT INTO "BiodataGenerations"("userId", channel, template, language, "includeContact", status, "durationMs", bytes, "createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [userId, channel, options.template, options.language, options.includeContact, status, ms, bytes, now],
    );
  }

  /** The member's current data, read fresh each time so a biodata never shows stale values. */
  async snapshot(userId: string, includeContact: boolean, now: Date): Promise<BiodataSnapshot> {
    const result = await this.db.query(
      `SELECT u.name, u.email, u.mobile, p."profileRef", p."idVerified",
              date_part('year', age($2::date, pp."dateOfBirth"))::int AS age, pp."heightCm", pp."maritalStatus"::text AS "maritalStatus",
              COALESCE(pp."spokenLanguages", ARRAY[]::text[]) AS "spokenLanguages", pp."eatingHabits"::text AS diet,
              pr.religion, pr.caste, pr.subcaste, pr.gothra, pr.manglik::text AS manglik,
              pl.city, pl.state, pl.country,
              pw.education, pw."employmentType"::text AS "employmentType", pw.occupation, pw."annualIncomeRange" AS "incomeRange",
              pf."familyStatus", pf."aboutMyself", pf."lookingFor",
              ls."smokingHabits" AS smoking, ls."drinkingHabits" AS drinking,
              COALESCE(ls.hobbies, ARRAY[]::text[]) AS hobbies, COALESCE(ls.interests, ARRAY[]::text[]) AS interests,
              to_char(ho."birthTime", 'HH24:MI') AS "birthTime",
              NULLIF(concat_ws(', ', ho."birthCity", ho."birthState", ho."birthPlaceCountry"), '') AS "birthPlace",
              ho.star, ho.raasi, ho.rashi, ho.nakshatra, ho."nakshatraPada",
              pf2."prefAgeMin", pf2."prefAgeMax", pf2."prefHeightMinCm", pf2."prefHeightMaxCm",
              COALESCE(pf2."prefMaritalStatus", ARRAY[]::text[]) AS "prefMaritalStatus", COALESCE(pf2."prefMotherTongue", ARRAY[]::text[]) AS "prefMotherTongue",
              COALESCE(pf2."prefEatingHabits", ARRAY[]::text[]) AS "prefDiet",
              COALESCE(prr."prefReligion", ARRAY[]::text[]) AS "prefReligion", COALESCE(prr."prefCaste", ARRAY[]::text[]) AS "prefCaste",
              COALESCE(ploc."prefState", ARRAY[]::text[]) AS "prefState", COALESCE(ploc."prefCity", ARRAY[]::text[]) AS "prefCity",
              COALESCE(pcar."prefEducation", ARRAY[]::text[]) AS "prefEducation", COALESCE(pcar."prefOccupation", ARRAY[]::text[]) AS "prefOccupation"
         FROM "Users" u
         JOIN "Profiles" p ON p."userId" = u.id
         JOIN "ProfilePersonal" pp ON pp."profileId" = p.id
         LEFT JOIN "ProfileReligious" pr ON pr."profileId" = p.id
         LEFT JOIN "ProfileLocations" pl ON pl."profileId" = p.id
         LEFT JOIN "ProfileProfessional" pw ON pw."profileId" = p.id
         LEFT JOIN "ProfileFamilyBio" pf ON pf."profileId" = p.id
         LEFT JOIN "ProfileLifestyle" ls ON ls."profileId" = p.id
         LEFT JOIN "ProfileHoroscope" ho ON ho."profileId" = p.id
         LEFT JOIN "PartnerPreferences" pf2 ON pf2."userId" = u.id
         LEFT JOIN "PartnerPrefReligious" prr ON prr."prefId" = pf2.id
         LEFT JOIN "PartnerPrefLocation" ploc ON ploc."prefId" = pf2.id
         LEFT JOIN "PartnerPrefCareer" pcar ON pcar."prefId" = pf2.id
        WHERE u.id = $1`,
      [userId, now.toISOString().slice(0, 10)],
    );
    const r = result.rows[0];
    if (!r) throw unavailable();
    return {
      profileRef: r.profileRef,
      fullName: r.name,
      age: r.age,
      heightCm: r.heightCm,
      maritalStatus: r.maritalStatus,
      spokenLanguages: r.spokenLanguages,
      diet: r.diet,
      religion: r.religion,
      caste: r.caste,
      subcaste: r.subcaste,
      gothra: r.gothra,
      manglik: r.manglik,
      city: r.city,
      state: r.state,
      country: r.country,
      education: r.education,
      employmentType: r.employmentType,
      occupation: r.occupation,
      incomeRange: r.incomeRange,
      familyStatus: r.familyStatus,
      aboutMyself: r.aboutMyself,
      lookingFor: r.lookingFor,
      smoking: r.smoking,
      drinking: r.drinking,
      hobbies: r.hobbies,
      interests: r.interests,
      birthTime: r.birthTime,
      birthPlace: r.birthPlace,
      // The coded fields (phase 3) win over the older free-text ones.
      star: r.nakshatra ? `${nakshatraName(r.nakshatra)}${r.nakshatraPada ? ` (pada ${r.nakshatraPada})` : ''}` : r.star,
      raasi: rashiName(r.rashi) ?? r.raasi,
      preferences: {
        ageMin: r.prefAgeMin,
        ageMax: r.prefAgeMax,
        heightMinCm: r.prefHeightMinCm,
        heightMaxCm: r.prefHeightMaxCm,
        maritalStatus: r.prefMaritalStatus,
        motherTongue: r.prefMotherTongue,
        religion: r.prefReligion,
        caste: r.prefCaste,
        state: r.prefState,
        city: r.prefCity,
        education: r.prefEducation,
        occupation: r.prefOccupation,
        diet: r.prefDiet,
      },
      contact: includeContact ? { mobile: r.mobile ?? null, email: r.email ?? null } : null,
      verified: r.idVerified === true,
    };
  }

  /** Admin dashboard figures over a window: volume, failure rate, p95 latency. */
  async stats(sinceDays: number) {
    const result = await this.db.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'failed')::int AS failed,
              COALESCE(percentile_disc(0.95) WITHIN GROUP (ORDER BY "durationMs") FILTER (WHERE status = 'ok'), 0)::int AS "p95Ms"
         FROM "BiodataGenerations" WHERE channel IN ('download','share') AND "createdAt" > $1 AND "durationMs" > 0`,
      [new Date(this.clock().getTime() - sinceDays * DAY_MS)],
    );
    const row = result.rows[0];
    return { sinceDays, total: row.total as number, failed: row.failed as number, failureRate: row.total > 0 ? row.failed / row.total : 0, p95Ms: row.p95Ms as number };
  }
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
