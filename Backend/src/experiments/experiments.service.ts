import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import type { DatabaseClient } from '../database/database.types';
import { DatabaseService } from '../database/database.service';
import type { CreateExperimentDto } from './dto/experiments.dto';
import { cleanProps, pickVariant, SURFACE_VARIANTS, variantsProblem, zScore, type Surface, type Variant } from './experiments.domain';

const fail = (status: HttpStatus, code: string, message: string) => new ApiException(status, code, message, null);
/** Events one member may send per hour; more are dropped silently (analytics must never break the app). */
const EVENTS_PER_HOUR = 120;

interface ExperimentRow {
  id: string;
  key: string;
  surface: Surface;
  description: string;
  variants: Variant[];
  status: 'draft' | 'running' | 'stopped';
  startedAt: Date | null;
  stoppedAt: Date | null;
  createdAt: Date;
}

/**
 * Phase 3 story 9: A/B tests on the recommendation ranking and the paywall, product events, and the funnel and cohort
 * numbers admins read. Members are assigned when they first reach the surface, so results count real exposure.
 */
@Injectable()
export class ExperimentsService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * The member's variant on a surface, assigning it on first use. Null when nothing runs there. Callable on any client
   * (the recommendation transaction uses it), like ReferralsService.attribute.
   */
  static async assign(client: DatabaseClient, surface: Surface, userId: string): Promise<string | null> {
    const running = await client.query(`SELECT id, key, variants FROM "Experiments" WHERE surface = $1 AND status = 'running'`, [surface]);
    const experiment = running.rows[0] as { id: string; key: string; variants: Variant[] } | undefined;
    if (!experiment) return null;
    const variant = pickVariant(experiment.key, userId, experiment.variants);
    await client.query(
      `INSERT INTO "ExperimentAssignments" ("experimentId", "userId", variant) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [experiment.id, userId, variant],
    );
    const stored = await client.query(`SELECT variant FROM "ExperimentAssignments" WHERE "experimentId" = $1 AND "userId" = $2`, [experiment.id, userId]);
    return (stored.rows[0] as { variant: string } | undefined)?.variant ?? variant;
  }

  async mine(userId: string) {
    const assignments: Record<string, string> = {};
    for (const surface of Object.keys(SURFACE_VARIANTS) as Surface[]) {
      const variant = await ExperimentsService.assign({ query: (text: string, params?: unknown[]) => this.db.query(text, params) } as DatabaseClient, surface, userId);
      if (variant) assignments[surface] = variant;
    }
    return { assignments };
  }

  async recordEvent(userId: string, name: string, props: unknown): Promise<void> {
    const recent = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "AnalyticsEvents" WHERE "userId" = $1 AND "createdAt" > now() - interval '1 hour'`,
      [userId],
    );
    if ((recent.rows[0]?.n ?? 0) >= EVENTS_PER_HOUR) return;
    await this.db.query(`INSERT INTO "AnalyticsEvents" ("userId", name, props) VALUES ($1, $2, $3::jsonb)`, [userId, name, JSON.stringify(cleanProps(props))]);
  }

  async list() {
    const { rows } = await this.db.query<ExperimentRow>(
      `SELECT id, key, surface, description, variants, status, "startedAt", "stoppedAt", "createdAt" FROM "Experiments" ORDER BY "createdAt" DESC LIMIT 50`,
    );
    return { items: await Promise.all(rows.map(async (row) => ({ ...row, results: await this.results(row) }))) };
  }

  async create(adminId: string, dto: CreateExperimentDto, audit: { requestId: string; ip: string; userAgent: string }) {
    const problem = variantsProblem(dto.surface, dto.variants);
    if (problem) throw fail(HttpStatus.BAD_REQUEST, 'EXPERIMENT_INVALID', problem);
    try {
      const { rows } = await this.db.query<{ id: string }>(
        `INSERT INTO "Experiments" (key, surface, description, variants, "createdBy") VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id`,
        [dto.key, dto.surface, dto.description?.trim() ?? '', JSON.stringify(dto.variants.map((v) => ({ name: v.name, weight: v.weight }))), adminId],
      );
      await this.audit(adminId, 'EXPERIMENT_CREATED', `key=${dto.key} surface=${dto.surface}`, audit);
      return { id: rows[0].id, status: 'draft' as const };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw fail(HttpStatus.CONFLICT, 'EXPERIMENT_EXISTS', 'An experiment with this key already exists.');
      throw error;
    }
  }

  async setStatus(adminId: string, id: string, next: 'running' | 'stopped', audit: { requestId: string; ip: string; userAgent: string }) {
    try {
      const { rows } = await this.db.query<{ key: string }>(
        next === 'running'
          ? `UPDATE "Experiments" SET status = 'running', "startedAt" = now() WHERE id = $1 AND status = 'draft' RETURNING key`
          : `UPDATE "Experiments" SET status = 'stopped', "stoppedAt" = now() WHERE id = $1 AND status = 'running' RETURNING key`,
        [id],
      );
      if (!rows[0]) {
        const exists = await this.db.query(`SELECT 1 FROM "Experiments" WHERE id = $1`, [id]);
        if (!exists.rows[0]) throw fail(HttpStatus.NOT_FOUND, 'EXPERIMENT_NOT_FOUND', 'That experiment does not exist.');
        throw fail(HttpStatus.CONFLICT, 'EXPERIMENT_STATE', next === 'running' ? 'Only a draft can be started.' : 'Only a running experiment can be stopped.');
      }
      await this.audit(adminId, next === 'running' ? 'EXPERIMENT_STARTED' : 'EXPERIMENT_STOPPED', `key=${rows[0].key}`, audit);
      return { id, status: next };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw fail(HttpStatus.CONFLICT, 'EXPERIMENT_SURFACE_BUSY', 'Another experiment is already running on this surface. Stop it first.');
      }
      throw error;
    }
  }

  /**
   * Per variant: members assigned, and how many of them (after assignment) opened a recommendation, viewed the paywall,
   * started checkout, sent an interest, and paid. The z score compares each variant's paid rate with the control's.
   */
  private async results(experiment: ExperimentRow) {
    const { rows } = await this.db.query<{
      variant: string; assigned: number; opened: number; paywall: number; checkout: number; interested: number; paid: number;
    }>(
      `SELECT a.variant,
              count(*)::int AS assigned,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "AnalyticsEvents" e WHERE e."userId" = a."userId" AND e.name = 'recommendation_opened' AND e."createdAt" >= a."assignedAt"))::int AS opened,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "AnalyticsEvents" e WHERE e."userId" = a."userId" AND e.name = 'paywall_viewed' AND e."createdAt" >= a."assignedAt"))::int AS paywall,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "AnalyticsEvents" e WHERE e."userId" = a."userId" AND e.name = 'checkout_started' AND e."createdAt" >= a."assignedAt"))::int AS checkout,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "Interests" i WHERE i."senderId" = a."userId" AND i."createdAt" >= a."assignedAt"))::int AS interested,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "PaymentOrders" o WHERE o."userId" = a."userId" AND o.status = 'paid' AND o."createdAt" >= a."assignedAt"))::int AS paid
         FROM "ExperimentAssignments" a WHERE a."experimentId" = $1 GROUP BY a.variant`,
      [experiment.id],
    );
    const byName = new Map(rows.map((r) => [r.variant, r]));
    const control = byName.get(experiment.variants[0].name);
    return experiment.variants.map((v, index) => {
      const r = byName.get(v.name) ?? { variant: v.name, assigned: 0, opened: 0, paywall: 0, checkout: 0, interested: 0, paid: 0 };
      const z = index === 0 || !control ? null : zScore(control.paid, control.assigned, r.paid, r.assigned);
      return { ...r, weight: v.weight, paidRate: r.assigned ? r.paid / r.assigned : 0, paidZ: z === null ? null : Math.round(z * 100) / 100 };
    });
  }

  /** Members who registered in the last `days` days, and how far each got. */
  async funnel(days = 30) {
    const { rows } = await this.db.query(
      `SELECT count(*)::int AS registered,
              count(*) FILTER (WHERE u."mobileVerified")::int AS verified,
              count(*) FILTER (WHERE u."profileReviewStatus" IN ('submitted', 'approved', 'needsChanges', 'rejected'))::int AS submitted,
              count(*) FILTER (WHERE u."profileReviewStatus" = 'approved')::int AS approved,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "Interests" i WHERE i."senderId" = u.id))::int AS "sentInterest",
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "Interests" i WHERE (i."senderId" = u.id OR i."receiverId" = u.id) AND i.status = 'accepted'))::int AS matched,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "PaymentOrders" o WHERE o."userId" = u.id AND o.status = 'paid'))::int AS paid
         FROM "Users" u WHERE u.role = 'user' AND u."createdAt" > now() - make_interval(days => $1)`,
      [days],
    );
    return { days, ...rows[0] };
  }

  /**
   * Weekly signup cohorts (IST weeks starting Monday): size, approved, paid, and how many came back (an app_open event)
   * in each of the four weeks after the signup week.
   */
  async cohorts(weeks = 8) {
    const { rows } = await this.db.query(
      `WITH members AS (
         SELECT u.id, date_trunc('week', u."createdAt" AT TIME ZONE 'Asia/Kolkata') AS week, u."profileReviewStatus"
           FROM "Users" u
          WHERE u.role = 'user' AND u."createdAt" AT TIME ZONE 'Asia/Kolkata' >= date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata') - make_interval(weeks => $1 - 1)
       ), opens AS (
         SELECT DISTINCT e."userId", date_trunc('week', e."createdAt" AT TIME ZONE 'Asia/Kolkata') AS week
           FROM "AnalyticsEvents" e JOIN members m ON m.id = e."userId" WHERE e.name = 'app_open'
       )
       SELECT to_char(m.week, 'YYYY-MM-DD') AS week,
              count(*)::int AS size,
              count(*) FILTER (WHERE m."profileReviewStatus" = 'approved')::int AS approved,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "PaymentOrders" o WHERE o."userId" = m.id AND o.status = 'paid'))::int AS paid,
              ${[1, 2, 3, 4]
                .map((n) => `count(*) FILTER (WHERE EXISTS (SELECT 1 FROM opens o WHERE o."userId" = m.id AND o.week = m.week + interval '${n} week'))::int AS "week${n}"`)
                .join(',\n              ')}
         FROM members m GROUP BY m.week ORDER BY m.week DESC`,
      [weeks],
    );
    return { weeks, items: rows };
  }

  private async audit(adminId: string, action: string, notes: string, audit: { requestId: string; ip: string; userAgent: string }) {
    await this.db.query(
      `INSERT INTO "AdminAuditLog"("adminId", action, "targetId", notes, "requestId", "ipAddress", "userAgent", "createdAt")
       VALUES ($1, $2, NULL, $3, $4, $5, $6, now())`,
      [adminId, action, notes, audit.requestId, audit.ip, audit.userAgent],
    );
  }
}
