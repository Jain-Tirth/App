import type { AgeMinimums } from './discovery.types';
import { CARD_COLUMNS, CARD_JOINS, VISIBLE_FROM, VISIBLE_WHERE, minimumValues, type BuiltQuery } from './discovery-queries';

/*
 * Prime "who viewed me" queries (story 9). Kept out of discovery-queries.ts on purpose: the search and
 * recommendation request path carries no COUNT (story 6 AC3, checked statically), and the viewer teaser does.
 */

/**
 * Members who viewed the caller since `since`, one row per viewer, most recent view first. The hard
 * filters run with the caller as the one looking, so a blocked, hidden or no-longer-approved viewer
 * never appears. Parameters: $1 caller, $2/$3 minimum ages, $4 since, $5 limit.
 */
export function buildViewersQuery(callerId: string, ageMinimums: AgeMinimums, since: Date, limit: number): BuiltQuery {
  return {
    text: `SELECT ${CARD_COLUMNS}, to_char(v."viewedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "viewedAt"
FROM ${VISIBLE_FROM}
  JOIN (
    SELECT "viewerId", max("viewedAt") AS "viewedAt" FROM "ProfileViews"
    WHERE "viewedId" = $1 AND "viewedAt" >= $4 GROUP BY "viewerId"
  ) v ON v."viewerId" = u."id"
  ${CARD_JOINS}
WHERE ${VISIBLE_WHERE}
ORDER BY v."viewedAt" DESC, p."profileRef" DESC
LIMIT $5`,
    values: [...minimumValues(callerId, ageMinimums), since.toISOString(), limit],
  };
}

export function buildViewerCountQuery(callerId: string, ageMinimums: AgeMinimums, since: Date): BuiltQuery {
  return {
    text: `SELECT count(*)::int AS "count"
FROM ${VISIBLE_FROM}
  JOIN (
    SELECT DISTINCT "viewerId" FROM "ProfileViews" WHERE "viewedId" = $1 AND "viewedAt" >= $4
  ) v ON v."viewerId" = u."id"
WHERE ${VISIBLE_WHERE}`,
    values: [...minimumValues(callerId, ageMinimums), since.toISOString()],
  };
}
