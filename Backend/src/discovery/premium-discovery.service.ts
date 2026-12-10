import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types';
import { ApiException } from '../common/api-error';
import { DatabaseService } from '../database/database.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { ADVANCED_FILTER_NAMES, type AdvancedFilters } from './advanced-filters';
import { buildViewerCountQuery, buildViewersQuery } from './viewer-queries';
import { DEFAULT_PAGE_SIZE, type SearchPage } from './discovery.service';
import {
  DISCOVERY_AGE_MINIMUMS,
  DISCOVERY_REPOSITORY,
  SEARCH_FILTER_NAMES,
  type AgeMinimums,
  type DiscoveryCard,
  type DiscoveryRepository,
  type SearchFilters,
} from './discovery.types';
import type { SearchFiltersDto } from './dto/premium-search.dto';
import { decodeCursor, encodeCursor } from './search-cursor';

export const MAX_SAVED_SEARCHES = 10;
/** Free members still see how many people looked, over this window. */
export const VIEWER_TEASER_DAYS = 30;
export const MAX_VIEWERS = 100;
/** "New" counts stop here ("50+") so the saved-search list stays one cheap query per search. */
const NEW_COUNT_CAP = 50;
const DAY_MS = 86_400_000;
export const PREMIUM_CLOCK = Symbol('PREMIUM_CLOCK');

export interface ViewerCard extends DiscoveryCard {
  viewedAt: string;
}

export interface SavedSearch {
  id: string;
  name: string;
  filters: SearchFiltersDto;
  createdAt: string;
  lastRunAt: string;
}

export type SavedSearchWithNew = SavedSearch & { newCount: number; newCountCapped: boolean };

/** Splits one flat filter object into the basic part and the Prime part. */
export function splitFilters(input: SearchFiltersDto): { basic: SearchFilters; advanced: AdvancedFilters } {
  const basic: SearchFilters = {};
  for (const name of SEARCH_FILTER_NAMES) if (input[name] !== undefined) basic[name] = input[name];
  const advanced: Record<string, unknown> = {};
  for (const name of ADVANCED_FILTER_NAMES) if (input[name] !== undefined && input[name] !== false) advanced[name] = input[name];
  return { basic, advanced: advanced as AdvancedFilters };
}

function assertSensibleRanges(advanced: AdvancedFilters): void {
  const bad =
    (advanced.ageMin !== undefined && advanced.ageMax !== undefined && advanced.ageMin > advanced.ageMax) ||
    (advanced.heightMinCm !== undefined && advanced.heightMaxCm !== undefined && advanced.heightMinCm > advanced.heightMaxCm);
  if (bad) throw new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'The smallest value cannot be larger than the largest.', null);
}

@Injectable()
export class PremiumDiscoveryService {
  constructor(
    @Inject(DISCOVERY_REPOSITORY) private readonly repository: DiscoveryRepository,
    @Inject(DISCOVERY_AGE_MINIMUMS) private readonly ageMinimums: AgeMinimums,
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementsService,
    @Inject(PREMIUM_CLOCK) private readonly clock: () => Date,
  ) {}

  // ---------- advanced search ----------

  /** Basic filters are free; any Prime filter needs `discovery.advancedFilters`. */
  async search(
    user: AuthenticatedUser,
    input: SearchFiltersDto & { limit?: number; cursor?: string },
    extra: { createdAfter?: Date } = {},
  ): Promise<SearchPage> {
    const { basic, advanced } = splitFilters(input);
    if (Object.keys(advanced).length > 0) {
      assertSensibleRanges(advanced);
      await this.entitlements.assert(user.sub, 'discovery.advancedFilters');
    }
    const limit = input.limit ?? DEFAULT_PAGE_SIZE;
    const rows = await this.repository.search({
      callerId: user.sub,
      ageMinimums: this.ageMinimums,
      filters: basic,
      advanced,
      createdAfter: extra.createdAfter,
      after: input.cursor ? decodeCursor(input.cursor) : null,
      fetch: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(({ createdAt: _createdAt, ...card }) => card),
      nextCursor: rows.length > limit ? encodeCursor({ createdAt: last.createdAt, profileRef: last.profileRef }) : null,
    };
  }

  // ---------- who viewed me ----------

  /**
   * Prime members see who viewed them within their plan's history window. Everyone else sees only a
   * count, over a fixed teaser window, so the feature is visible without handing out the list.
   */
  async viewers(user: AuthenticatedUser): Promise<
    { locked: false; days: number | null; items: ViewerCard[] } | { locked: true; days: number; count: number }
  > {
    const now = this.clock();
    if (await this.entitlements.can(user.sub, 'discovery.whoViewed')) {
      const days = await this.entitlements.limit(user.sub, 'whoViewed.historyDays');
      // null = unlimited; a limit of 0 while entitled is treated as the teaser window rather than "nothing".
      const window = days === null ? 3650 : days > 0 ? days : VIEWER_TEASER_DAYS;
      const query = buildViewersQuery(user.sub, this.ageMinimums, new Date(now.getTime() - window * DAY_MS), MAX_VIEWERS);
      const result = await this.db.query(query.text, query.values);
      return { locked: false, days, items: result.rows as ViewerCard[] };
    }
    const query = buildViewerCountQuery(user.sub, this.ageMinimums, new Date(now.getTime() - VIEWER_TEASER_DAYS * DAY_MS));
    const result = await this.db.query(query.text, query.values);
    return { locked: true, days: VIEWER_TEASER_DAYS, count: (result.rows[0]?.count as number | undefined) ?? 0 };
  }

  // ---------- saved searches ----------

  async listSaved(user: AuthenticatedUser): Promise<SavedSearchWithNew[]> {
    await this.entitlements.assert(user.sub, 'discovery.savedSearches');
    const rows = (await this.db.query(`SELECT * FROM "SavedSearches" WHERE "userId" = $1 ORDER BY "createdAt" DESC`, [user.sub])).rows;
    const out: SavedSearchWithNew[] = [];
    for (const row of rows) {
      const saved = this.toSaved(row);
      const { basic, advanced } = splitFilters(saved.filters);
      const found = await this.repository.search({
        callerId: user.sub,
        ageMinimums: this.ageMinimums,
        filters: basic,
        advanced,
        createdAfter: new Date(saved.lastRunAt),
        after: null,
        fetch: NEW_COUNT_CAP + 1,
      });
      out.push({ ...saved, newCount: Math.min(found.length, NEW_COUNT_CAP), newCountCapped: found.length > NEW_COUNT_CAP });
    }
    return out;
  }

  async save(user: AuthenticatedUser, name: string, filters: SearchFiltersDto): Promise<SavedSearch> {
    await this.entitlements.assert(user.sub, 'discovery.savedSearches');
    const { basic, advanced } = splitFilters(filters);
    if (Object.keys(basic).length + Object.keys(advanced).length === 0) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'SAVED_SEARCH_EMPTY', 'Pick at least one filter to save a search.', null);
    }
    assertSensibleRanges(advanced);
    // Saving a search that uses Prime filters needs the filters entitlement too: it would be unusable otherwise.
    if (Object.keys(advanced).length > 0) await this.entitlements.assert(user.sub, 'discovery.advancedFilters');
    const stored = { ...basic, ...advanced };
    return this.db.transaction(async (client) => {
      // Serialise one member's saves so the cap cannot be beaten by two requests at once.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`saved-searches:${user.sub}`]);
      const count = (await client.query(`SELECT count(*)::int AS n FROM "SavedSearches" WHERE "userId" = $1`, [user.sub])).rows[0].n as number;
      if (count >= MAX_SAVED_SEARCHES) {
        throw new ApiException(HttpStatus.CONFLICT, 'SAVED_SEARCH_LIMIT', `You can keep up to ${MAX_SAVED_SEARCHES} saved searches. Delete one to add another.`, { limit: MAX_SAVED_SEARCHES });
      }
      const dup = await client.query(`SELECT 1 FROM "SavedSearches" WHERE "userId" = $1 AND lower("name") = lower($2)`, [user.sub, name]);
      if (dup.rows.length > 0) throw new ApiException(HttpStatus.CONFLICT, 'SAVED_SEARCH_EXISTS', 'You already have a saved search with that name.', null);
      const inserted = await client.query(
        `INSERT INTO "SavedSearches" ("userId", "name", "filters", "createdAt", "lastRunAt") VALUES ($1, $2, $3::jsonb, $4, $4) RETURNING *`,
        [user.sub, name, JSON.stringify(stored), this.clock()],
      );
      return this.toSaved(inserted.rows[0]);
    });
  }

  async remove(user: AuthenticatedUser, id: string): Promise<void> {
    const result = await this.db.query(`DELETE FROM "SavedSearches" WHERE "id" = $1 AND "userId" = $2`, [id, user.sub]);
    if (result.rowCount === 0) throw this.notFound();
  }

  /**
   * Runs a saved search. The first page (no cursor) marks it as looked at, so "new" counts restart;
   * `onlyNew` shows just what appeared since the previous run.
   */
  async run(user: AuthenticatedUser, id: string, page: { limit?: number; cursor?: string }, onlyNew: boolean): Promise<SearchPage> {
    await this.entitlements.assert(user.sub, 'discovery.savedSearches');
    const row = (await this.db.query(`SELECT * FROM "SavedSearches" WHERE "id" = $1 AND "userId" = $2`, [id, user.sub])).rows[0];
    if (!row) throw this.notFound();
    const saved = this.toSaved(row);
    const result = await this.search(user, { ...saved.filters, ...page }, onlyNew ? { createdAfter: new Date(saved.lastRunAt) } : {});
    if (!page.cursor) await this.db.query(`UPDATE "SavedSearches" SET "lastRunAt" = $2 WHERE "id" = $1`, [id, this.clock()]);
    return result;
  }

  private notFound(): ApiException {
    return new ApiException(HttpStatus.NOT_FOUND, 'SAVED_SEARCH_NOT_FOUND', 'That saved search no longer exists.', null);
  }

  private toSaved(row: Record<string, unknown>): SavedSearch {
    return {
      id: row.id as string,
      name: row.name as string,
      filters: row.filters as SearchFiltersDto,
      createdAt: (row.createdAt as Date).toISOString(),
      lastRunAt: (row.lastRunAt as Date).toISOString(),
    };
  }
}
