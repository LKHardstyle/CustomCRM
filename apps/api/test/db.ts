import { createDb, type Db } from "../src/db/database.ts";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.ts";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";

/**
 * Returns the test database URL. Database tests are mandatory in CI: a missing
 * TEST_DATABASE_URL fails the run there. Elsewhere they are skipped, with a warning.
 */
export function testDatabaseUrl(): string | undefined {
  const url = process.env["TEST_DATABASE_URL"];
  if (url === undefined && process.env["CI"] !== undefined) {
    throw new Error("TEST_DATABASE_URL must be set in CI");
  }
  if (url === undefined) {
    // A skipped test passes: say so, or a run without a database looks like a green one.
    process.emitWarning("TEST_DATABASE_URL is not set: this file's database tests are skipped.");
  }
  return url;
}

export function createTestDb(url: string): Kysely<unknown> {
  return new Kysely<unknown>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 4 }) }),
  });
}

/**
 * Creates an isolated, empty schema with no migrations applied, for tests that migrate it
 * themselves.
 */
export async function createEmptySchema(url: string): Promise<{
  db: Db;
  cleanup: () => Promise<void>;
}> {
  const schema = `test_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = createTestDb(url);
  await sql`create schema ${sql.id(schema)}`.execute(admin);

  const scoped = new URL(url);
  scoped.searchParams.set("options", `-c search_path=${schema}`);
  const db = createDb(scoped.toString());

  return {
    db,
    cleanup: async () => {
      await db.destroy();
      await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
      await admin.destroy();
    },
  };
}

/**
 * Empties every table of the test's schema except the migration record, so each test starts
 * from an empty database. Tables are found at run time: a new migration needs no change here.
 */
export async function resetDatabase(db: Db): Promise<void> {
  const { rows } = await sql<{ name: string }>`
    select tablename as name from pg_tables
    where schemaname = current_schema() and tablename <> 'schema_migrations'
  `.execute(db);
  if (rows.length === 0) return;
  await sql`truncate ${sql.join(rows.map((row) => sql.id(row.name)))}`.execute(db);
}

/**
 * Creates an isolated, fully migrated schema so each test file starts from an empty database
 * and files never see each other's data.
 */
export async function createMigratedSchema(url: string): Promise<{
  db: Db;
  cleanup: () => Promise<void>;
}> {
  const schema = await createEmptySchema(url);
  await migrate(schema.db, MIGRATIONS_DIR);
  return schema;
}
