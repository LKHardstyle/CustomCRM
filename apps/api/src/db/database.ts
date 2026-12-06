import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";

/**
 * Table types for Kysely. Each feature adds its tables here alongside its SQL migration.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- populated by feature migrations
export interface Database {}

export type Db = Kysely<Database>;

export function createDb(connectionString: string): Db {
  const pool = new pg.Pool({
    connectionString,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // Guard against runaway queries holding connections and locks.
    statement_timeout: 15_000,
    application_name: "customcrm-api",
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
