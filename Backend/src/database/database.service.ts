import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Pool, QueryResult, QueryResultRow } from 'pg';
import { env } from '../config/env';
import type { DatabaseClient } from './database.types';

/**
 * Pool policy. Opening a Postgres connection is the slow part of a request burst
 * (TLS and SCRAM in production, port forwarding into Docker locally), and the
 * test reports traced every "timeout exceeded when trying to connect" to bursts
 * against an empty pool. So a few connections stay open between bursts, they
 * are opened at boot, and idle ones live longer before the pool closes them.
 */
export const DB_POOL = {
  max: 20,
  min: 4,
  idleTimeoutMillis: 300_000,
  connectionTimeoutMillis: 10_000,
} as const;

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private pool: Pool;

  constructor() {
    const connectionString = env.databaseUrl;

    this.pool = new Pool({
      connectionString,
      ...DB_POOL,
      keepAlive: true,
    });

    this.pool.on('error', (err) => {
      this.logger.error('Unexpected error on idle PostgreSQL client', err);
    });
  }

  async onModuleInit() {
    try {
      // Open the warm minimum together so the first burst of requests finds them ready.
      const clients = await Promise.all(
        Array.from({ length: DB_POOL.min }, () => this.pool.connect()),
      );
      clients.forEach((client) => client.release());
      this.logger.log('Connected to PostgreSQL successfully.');
    } catch (error) {
      this.logger.warn(
        `PostgreSQL initial ping failed (database may still be starting): ${(error as Error).message}`,
      );
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
    this.logger.log('PostgreSQL connection pool closed.');
  }

  async query<T extends QueryResultRow = any>(
    sql: string,
    params: any[] = [],
  ): Promise<QueryResult<T>> {
    return this.pool.query<T>(sql, params);
  }

  async callFunction<T extends QueryResultRow = any>(
    funcName: string,
    params: any[] = [],
    client?: DatabaseClient,
  ): Promise<T[]> {
    const placeholders = params.map((_, i) => `$${i + 1}`).join(', ');
    const sql = `SELECT * FROM ${funcName}(${placeholders})`;

    if (client) {
      const result = await client.query(sql, params);
      return result.rows as T[];
    }

    const result = await this.pool.query<T>(sql, params);
    return result.rows;
  }

  async callFunctionSingle<T extends QueryResultRow = any>(
    funcName: string,
    params: any[] = [],
    client?: DatabaseClient,
  ): Promise<T | null> {
    const rows = await this.callFunction<T>(funcName, params, client);
    return rows[0] ?? null;
  }

  async callProcedure(procName: string, params: any[] = []): Promise<void> {
    const placeholders = params.map((_, i) => `$${i + 1}`).join(', ');
    const sql = `CALL ${procName}(${placeholders})`;
    await this.pool.query(sql, params);
  }

  async transaction<T>(callback: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}
