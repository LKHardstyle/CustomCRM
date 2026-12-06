import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";

/**
 * Returns the test database URL. Database tests are mandatory in CI:
 * a missing TEST_DATABASE_URL fails the run there instead of silently skipping.
 */
export function testDatabaseUrl(): string | undefined {
  const url = process.env["TEST_DATABASE_URL"];
  if (url === undefined && process.env["CI"] !== undefined) {
    throw new Error("TEST_DATABASE_URL must be set in CI");
  }
  return url;
}

export function createTestDb(url: string): Kysely<unknown> {
  return new Kysely<unknown>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 4 }) }),
  });
}
