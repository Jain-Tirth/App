import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import { DatabaseService } from '../database/database.service';
import type { AuditTrail } from '../entitlements/entitlement.types';
import { writeAudit } from './admin-audit';
import { TAXONOMY_KINDS, type CreateTaxonomyDto, type UpdateTaxonomyDto } from './dto/operations.dto';
import { OPS_CLOCK } from './ops-settings.service';

function checkLabels(labels: Record<string, string> | undefined): void {
  if (labels === undefined) return;
  const bad = Object.entries(labels).some(([language, text]) => !/^[a-z]{2}$/.test(language) || typeof text !== 'string' || text.trim() === '' || text.length > 100) || Object.keys(labels).length > 10;
  if (bad) throw new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'Labels map two-letter language codes to text of at most 100 characters.', null);
}

@Injectable()
export class TaxonomyService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(OPS_CLOCK) private readonly clock: () => Date,
  ) {}

  /** What the forms show: active values only, in the order the team chose. */
  async publicList(kind: string) {
    if (!(TAXONOMY_KINDS as readonly string[]).includes(kind)) throw new ApiException(HttpStatus.NOT_FOUND, 'TAXONOMY_NOT_FOUND', 'That list does not exist.', null);
    const result = await this.db.query(`SELECT "value", labels FROM "TaxonomyValues" WHERE kind = $1 AND "isActive" = true ORDER BY "sortOrder", lower("value")`, [kind]);
    return { kind, items: result.rows };
  }

  async adminList(kind?: string) {
    const result = await this.db.query(
      `SELECT id, kind, "value", labels, "isActive", "sortOrder" FROM "TaxonomyValues" WHERE ($1::text IS NULL OR kind = $1) ORDER BY kind, "sortOrder", lower("value")`,
      [kind ?? null],
    );
    return { items: result.rows };
  }

  async create(adminId: string, dto: CreateTaxonomyDto, audit: AuditTrail) {
    checkLabels(dto.labels);
    const now = this.clock();
    return this.db.transaction(async (client) => {
      const exists = await client.query(`SELECT 1 FROM "TaxonomyValues" WHERE kind = $1 AND lower("value") = lower($2)`, [dto.kind, dto.value]);
      if (exists.rows.length > 0) throw new ApiException(HttpStatus.CONFLICT, 'TAXONOMY_EXISTS', 'That value is already in the list.', null);
      const row = (
        await client.query(
          `INSERT INTO "TaxonomyValues"(kind, "value", labels, "sortOrder", "createdAt", "updatedAt") VALUES ($1,$2,$3::jsonb,$4,$5,$5) RETURNING id, kind, "value", labels, "isActive", "sortOrder"`,
          [dto.kind, dto.value, JSON.stringify(dto.labels ?? {}), dto.sortOrder ?? 0, now],
        )
      ).rows[0];
      await writeAudit(client, adminId, 'taxonomy.create', `${dto.kind}: ${dto.value}`, audit, now);
      return row;
    });
  }

  /** The value text is never edited: profiles already store it. Switch it off and add a new one instead. */
  async update(adminId: string, id: string, dto: UpdateTaxonomyDto, audit: AuditTrail) {
    checkLabels(dto.labels);
    const now = this.clock();
    return this.db.transaction(async (client) => {
      const row = (
        await client.query(
          `UPDATE "TaxonomyValues" SET labels = COALESCE($2::jsonb, labels), "isActive" = COALESCE($3, "isActive"), "sortOrder" = COALESCE($4, "sortOrder"), "updatedAt" = $5
            WHERE id = $1 RETURNING id, kind, "value", labels, "isActive", "sortOrder"`,
          [id, dto.labels ? JSON.stringify(dto.labels) : null, dto.isActive ?? null, dto.sortOrder ?? null, now],
        )
      ).rows[0];
      if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'TAXONOMY_NOT_FOUND', 'That value does not exist.', null);
      await writeAudit(client, adminId, 'taxonomy.update', `${row.kind}: ${row.value} ${JSON.stringify(dto)}`, audit, now);
      return row;
    });
  }
}
