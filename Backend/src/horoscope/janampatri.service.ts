import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth.types';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { minimumValues, VISIBLE_FROM, VISIBLE_WHERE } from '../discovery/discovery-queries';
import { profileNotFound } from '../discovery/discovery.errors';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { detectFileKind } from '../kyc/kyc.domain';
import { OBJECT_STORAGE, type ObjectStorage } from '../storage/object-storage';

/** PDF, JPEG or PNG only, up to 10 MB (spec/03 section 11). */
export const JANAMPATRI_MAX_BYTES = 10 * 1024 * 1024;
export const JANAMPATRI_URL_TTL_SECONDS = 600;
const MIME_BY_KIND = { pdf: 'application/pdf', jpeg: 'image/jpeg', png: 'image/png' } as const;
export const JANAMPATRI_CONTENT_TYPES = Object.values(MIME_BY_KIND);

export interface JanampatriTicket {
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresAt: string;
}

export interface JanampatriLink {
  url: string;
  expiresAt: string;
  contentType: string;
}

export interface AdminAudit {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}

const bad = (code: string, message: string, details: unknown = null) => new ApiException(HttpStatus.BAD_REQUEST, code, message, details);
const notFound = () => new ApiException(HttpStatus.NOT_FOUND, 'JANAMPATRI_NOT_FOUND', 'No janampatri has been uploaded.', null);
const uploadNotFound = () => bad('UPLOAD_NOT_FOUND', 'No uploaded file was found for this upload.');
const profileIncomplete = () => new ApiException(HttpStatus.CONFLICT, 'PROFILE_INCOMPLETE', 'Save your personal details first.', null);

/**
 * The janampatri (birth-chart document) in the private bucket under `horoscope/{userId}/`.
 * Bytes travel between the browser and storage only; the API signs URLs and checks what arrived.
 */
@Injectable()
export class JanampatriService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly entitlements: EntitlementsService,
  ) {}

  async requestUpload(user: AuthenticatedUser, input: { contentType: string; sizeBytes: number }): Promise<JanampatriTicket> {
    if (input.sizeBytes > JANAMPATRI_MAX_BYTES) {
      throw bad('FILE_TOO_LARGE', 'Files can be at most 10 MB.', { maxBytes: JANAMPATRI_MAX_BYTES });
    }
    if (!(JANAMPATRI_CONTENT_TYPES as readonly string[]).includes(input.contentType)) {
      throw bad('FILE_TYPE_NOT_ALLOWED', 'This file type is not accepted.');
    }

    const key = `horoscope/${user.sub}/${randomUUID()}`;
    const replaced = await this.db.transaction(async (client) => {
      const profile = await client.query(
        `SELECT p."id", ho."janampatriPendingKey" AS "pendingKey"
           FROM "Profiles" p LEFT JOIN "ProfileHoroscope" ho ON ho."profileId" = p."id"
          WHERE p."userId" = $1 FOR UPDATE OF p`,
        [user.sub],
      );
      const row = profile.rows[0] as { id: string; pendingKey: string | null } | undefined;
      if (!row) throw profileIncomplete();
      await client.query(
        `INSERT INTO "ProfileHoroscope" ("profileId", "janampatriPendingKey", "janampatriPendingContentType", "janampatriPendingSizeBytes", "updatedAt")
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT ("profileId") DO UPDATE SET
           "janampatriPendingKey" = EXCLUDED."janampatriPendingKey",
           "janampatriPendingContentType" = EXCLUDED."janampatriPendingContentType",
           "janampatriPendingSizeBytes" = EXCLUDED."janampatriPendingSizeBytes",
           "updatedAt" = now()`,
        [row.id, key, input.contentType, input.sizeBytes],
      );
      return row.pendingKey;
    });
    // An earlier upload that was never completed is abandoned now.
    if (replaced) await this.storage.remove(replaced);

    const signed = await this.storage.createUploadUrl({ key, contentType: input.contentType, expiresInSeconds: JANAMPATRI_URL_TTL_SECONDS });
    return { uploadUrl: signed.url, method: 'PUT', headers: { 'Content-Type': input.contentType }, expiresAt: signed.expiresAt.toISOString() };
  }

  /** Checks the bytes that reached storage, then makes them the member's janampatri. */
  async completeUpload(user: AuthenticatedUser, checksum: string): Promise<void> {
    const pending = (
      await this.db.query<{ key: string | null; contentType: string | null; sizeBytes: number | null }>(
        `SELECT ho."janampatriPendingKey" AS "key", ho."janampatriPendingContentType" AS "contentType",
                ho."janampatriPendingSizeBytes" AS "sizeBytes"
           FROM "Profiles" p JOIN "ProfileHoroscope" ho ON ho."profileId" = p."id"
          WHERE p."userId" = $1`,
        [user.sub],
      )
    ).rows[0];
    if (!pending?.key || !pending.contentType || pending.sizeBytes === null) throw uploadNotFound();

    const stored = await this.storage.inspect(pending.key, JANAMPATRI_MAX_BYTES + 1);
    // Nothing arrived yet: keep the ticket so the member can retry the PUT.
    if (!stored) throw uploadNotFound();

    const problem =
      stored.sizeBytes !== pending.sizeBytes
        ? bad('SIZE_MISMATCH', 'The uploaded file size differs from the declared size.')
        : stored.sha256Hex !== checksum.toLowerCase()
          ? bad('CHECKSUM_MISMATCH', 'The uploaded file does not match the provided checksum.')
          : this.kindMatches(stored.head, pending.contentType)
            ? null
            : bad('FILE_CONTENT_MISMATCH', 'The file content does not match the declared type.');
    if (problem) {
      await this.clearPending(user.sub, pending.key);
      await this.storage.remove(pending.key);
      throw problem;
    }

    const moved = await this.db.transaction(async (client) => {
      const old = await client.query(
        `SELECT ho."janampatriKey" AS "key" FROM "Profiles" p JOIN "ProfileHoroscope" ho ON ho."profileId" = p."id"
          WHERE p."userId" = $1 AND ho."janampatriPendingKey" = $2 FOR UPDATE OF ho`,
        [user.sub, pending.key],
      );
      // A newer ticket replaced this one while it was being checked.
      if (old.rows.length === 0) return null;
      await client.query(
        `UPDATE "ProfileHoroscope" ho SET
           "janampatriKey" = ho."janampatriPendingKey", "janampatriContentType" = ho."janampatriPendingContentType",
           "janampatriUploadedAt" = now(), "source" = 'uploaded',
           "janampatriPendingKey" = NULL, "janampatriPendingContentType" = NULL, "janampatriPendingSizeBytes" = NULL,
           "updatedAt" = now()
          FROM "Profiles" p WHERE p."id" = ho."profileId" AND p."userId" = $1`,
        [user.sub],
      );
      return { previous: (old.rows[0] as { key: string | null }).key };
    });
    if (!moved) {
      await this.storage.remove(pending.key);
      throw uploadNotFound();
    }
    if (moved.previous) await this.storage.remove(moved.previous);
  }

  /** Removes the janampatri and any upload in flight. Safe to repeat. */
  async remove(user: AuthenticatedUser): Promise<void> {
    const keys = await this.db.transaction(async (client) => {
      const result = await client.query(
        `SELECT ho."janampatriKey" AS "key", ho."janampatriPendingKey" AS "pendingKey"
           FROM "Profiles" p JOIN "ProfileHoroscope" ho ON ho."profileId" = p."id"
          WHERE p."userId" = $1 FOR UPDATE OF ho`,
        [user.sub],
      );
      const row = result.rows[0] as { key: string | null; pendingKey: string | null } | undefined;
      if (!row) return [];
      await client.query(
        `UPDATE "ProfileHoroscope" ho SET
           "janampatriKey" = NULL, "janampatriContentType" = NULL, "janampatriUploadedAt" = NULL,
           "janampatriPendingKey" = NULL, "janampatriPendingContentType" = NULL, "janampatriPendingSizeBytes" = NULL,
           "source" = CASE WHEN ho."rashi" IS NOT NULL OR ho."nakshatra" IS NOT NULL THEN 'manual' ELSE NULL END,
           "updatedAt" = now()
          FROM "Profiles" p WHERE p."id" = ho."profileId" AND p."userId" = $1`,
        [user.sub],
      );
      return [row.key, row.pendingKey].filter((key): key is string => Boolean(key));
    });
    for (const key of keys) await this.storage.remove(key);
  }

  async ownLink(user: AuthenticatedUser): Promise<JanampatriLink> {
    const row = (
      await this.db.query<{ key: string | null; contentType: string | null }>(
        `SELECT ho."janampatriKey" AS "key", ho."janampatriContentType" AS "contentType"
           FROM "Profiles" p JOIN "ProfileHoroscope" ho ON ho."profileId" = p."id" WHERE p."userId" = $1`,
        [user.sub],
      )
    ).rows[0];
    return this.link(row);
  }

  /** Another member's janampatri: the profile must be visible, and the details open (public, or the viewer is entitled). */
  async viewerLink(user: AuthenticatedUser, profileRef: string): Promise<JanampatriLink> {
    const row = (
      await this.db.query<{ key: string | null; contentType: string | null; visibility: string | null }>(
        `SELECT ho."janampatriKey" AS "key", ho."janampatriContentType" AS "contentType", ho."visibility"
           FROM ${VISIBLE_FROM}
           LEFT JOIN "ProfileHoroscope" ho ON ho."profileId" = p."id"
          WHERE ${VISIBLE_WHERE}
            AND p."profileRef" = $4`,
        [...minimumValues(user.sub, env.ageMinimums), profileRef],
      )
    ).rows[0];
    if (!row) throw profileNotFound();
    if (!row.key) throw notFound();
    if (row.visibility !== 'public') await this.entitlements.assert(user.sub, 'horoscope.full');
    return this.link(row);
  }

  /** Admins can open any member's janampatri; every opening is written to the admin audit log. */
  async adminLink(userId: string, adminId: string, audit: AdminAudit): Promise<JanampatriLink> {
    const row = (
      await this.db.query<{ key: string | null; contentType: string | null }>(
        `SELECT ho."janampatriKey" AS "key", ho."janampatriContentType" AS "contentType"
           FROM "Profiles" p JOIN "ProfileHoroscope" ho ON ho."profileId" = p."id" WHERE p."userId" = $1`,
        [userId],
      )
    ).rows[0];
    if (!row?.key) throw notFound();
    await this.db.query(
      `INSERT INTO "AdminAuditLog" ("adminId", "action", "targetId", "requestId", "ipAddress", "userAgent", "createdAt", "notes")
       VALUES ($1, 'VIEW_JANAMPATRI', $2, $3, $4, $5, now(), NULL)`,
      [adminId, userId, audit.requestId, audit.ip, audit.userAgent],
    );
    return this.link(row);
  }

  private kindMatches(head: Buffer, contentType: string): boolean {
    const kind = detectFileKind(head);
    return kind !== null && kind in MIME_BY_KIND && MIME_BY_KIND[kind as keyof typeof MIME_BY_KIND] === contentType;
  }

  private async clearPending(userId: string, key: string): Promise<void> {
    await this.db.query(
      `UPDATE "ProfileHoroscope" ho SET "janampatriPendingKey" = NULL, "janampatriPendingContentType" = NULL,
              "janampatriPendingSizeBytes" = NULL, "updatedAt" = now()
         FROM "Profiles" p WHERE p."id" = ho."profileId" AND p."userId" = $1 AND ho."janampatriPendingKey" = $2`,
      [userId, key],
    );
  }

  private async link(row: { key: string | null; contentType: string | null } | undefined): Promise<JanampatriLink> {
    if (!row?.key || !row.contentType) throw notFound();
    const signed = await this.storage.createReadUrl({ key: row.key, expiresInSeconds: JANAMPATRI_URL_TTL_SECONDS });
    return { url: signed.url, expiresAt: signed.expiresAt.toISOString(), contentType: row.contentType };
  }
}
