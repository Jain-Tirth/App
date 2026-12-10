import { Injectable } from '@nestjs/common';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import type { DatabaseClient } from '../database/database.types';
import { newReferralCode, normalizeReferralCode } from './referral-code';

export interface MyReferrals {
  code: string;
  link: string;
  visits: number;
  joined: number;
  approved: number;
}

/** Invite codes, who joined through them, and link opens (spec/13 section 6, "Referrals and invite tracking"). */
@Injectable()
export class ReferralsService {
  constructor(private readonly db: DatabaseService) {}

  /** The member's code (made on first use) and how their invites are doing. */
  async mine(userId: string): Promise<MyReferrals> {
    const code = await this.codeFor(userId);
    const stats = (
      await this.db.query<{ visits: number; joined: number; approved: number }>(
        `SELECT (SELECT COALESCE(sum(visits), 0) FROM "ReferralVisits" WHERE code = $2)::int AS visits,
                count(r.id)::int AS joined,
                count(r.id) FILTER (WHERE u."profileReviewStatus" = 'approved')::int AS approved
           FROM "Referrals" r JOIN "Users" u ON u.id = r."referredUserId"
          WHERE r."referrerId" = $1`,
        [userId, code],
      )
    ).rows[0];
    const base = env.mail.appPublicUrl.replace(/\/+$/, '');
    return { code, link: `${base}/signup?ref=${code}`, ...stats };
  }

  private async codeFor(userId: string): Promise<string> {
    const existing = await this.db.query<{ code: string }>(`SELECT code FROM "ReferralCodes" WHERE "userId" = $1`, [userId]);
    if (existing.rows[0]) return existing.rows[0].code;
    // A clash on the unique code is astronomically rare; try again a few times rather than fail.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const inserted = await this.db.query<{ code: string }>(
        `INSERT INTO "ReferralCodes"("userId", code) VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING code`,
        [userId, newReferralCode()],
      );
      if (inserted.rows[0]) return inserted.rows[0].code;
      const raced = await this.db.query<{ code: string }>(`SELECT code FROM "ReferralCodes" WHERE "userId" = $1`, [userId]);
      if (raced.rows[0]) return raced.rows[0].code;
    }
    throw new Error('could not allocate a referral code');
  }

  /** Counts an invite-link open. Unknown codes are ignored; nothing about the visitor is stored. */
  async recordVisit(rawCode: unknown): Promise<void> {
    const code = normalizeReferralCode(rawCode);
    if (!code) return;
    await this.db.query(
      `INSERT INTO "ReferralVisits"(code, day, visits)
       SELECT $1::varchar, current_date, 1 WHERE EXISTS (SELECT 1 FROM "ReferralCodes" WHERE code = $1::varchar)
       ON CONFLICT (code, day) DO UPDATE SET visits = "ReferralVisits".visits + 1`,
      [code],
    );
  }

  /**
   * Links a new member to the code they signed up with, inside the registration transaction.
   * An unknown or malformed code is ignored: a referral must never block someone from joining.
   */
  static async attribute(client: DatabaseClient, newUserId: string, rawCode: unknown): Promise<void> {
    const code = normalizeReferralCode(rawCode);
    if (!code) return;
    await client.query(
      `INSERT INTO "Referrals"("referrerId", "referredUserId", code)
       SELECT rc."userId", $1, rc.code FROM "ReferralCodes" rc WHERE rc.code = $2 AND rc."userId" <> $1
       ON CONFLICT ("referredUserId") DO NOTHING`,
      [newUserId, code],
    );
  }

  /** Admin: totals and the top referrers, so referrals are measurable. */
  async summary() {
    const totals = (
      await this.db.query(
        `SELECT (SELECT COALESCE(sum(visits), 0) FROM "ReferralVisits")::int AS visits,
                (SELECT count(*) FROM "Referrals")::int AS joined,
                (SELECT count(*) FROM "Referrals" r JOIN "Users" u ON u.id = r."referredUserId" WHERE u."profileReviewStatus" = 'approved')::int AS approved,
                (SELECT count(*) FROM "ReferralCodes")::int AS "membersWithCodes"`,
      )
    ).rows[0];
    const top = await this.db.query(
      `SELECT r."referrerId" AS "userId", u.name, p."profileUid", count(*)::int AS joined,
              count(*) FILTER (WHERE ru."profileReviewStatus" = 'approved')::int AS approved
         FROM "Referrals" r
         JOIN "Users" u ON u.id = r."referrerId"
         LEFT JOIN "Profiles" p ON p."userId" = u.id
         JOIN "Users" ru ON ru.id = r."referredUserId"
        GROUP BY r."referrerId", u.name, p."profileUid"
        ORDER BY joined DESC, approved DESC LIMIT 20`,
    );
    return { totals, topReferrers: top.rows };
  }
}
