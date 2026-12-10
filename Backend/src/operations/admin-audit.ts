import type { DatabaseClient } from '../database/database.types';
import type { AuditTrail } from '../entitlements/entitlement.types';

/** One row in the admin audit log, written in the same transaction as the change it records. */
export async function writeAudit(client: DatabaseClient, adminId: string, action: string, notes: string, audit: AuditTrail, at: Date): Promise<void> {
  await client.query(
    `INSERT INTO "AdminAuditLog"("adminId", action, notes, "requestId", "ipAddress", "userAgent", "createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [adminId, action, notes.slice(0, 1000), audit.requestId, audit.ip, audit.userAgent, at],
  );
}
