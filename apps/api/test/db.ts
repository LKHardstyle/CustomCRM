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

/** Where a test schema keeps a copy of the data its migrations seeded. */
const seedSchema = (schema: string): string => `${schema}_seed`;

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
      await sql`drop schema if exists ${sql.id(seedSchema(schema))} cascade`.execute(admin);
      await admin.destroy();
    },
  };
}

/** The tables of the test's schema, except the migration record. */
async function testTables(db: Db): Promise<{ schema: string; tables: string[] }> {
  const { rows } = await sql<{ schema: string; name: string | null }>`
    select current_schema() as schema, t.tablename as name
    from (select 1) as one
    left join pg_tables t
      on t.schemaname = current_schema() and t.tablename <> 'schema_migrations'
  `.execute(db);
  return {
    schema: rows[0]?.schema ?? "",
    tables: rows.flatMap((row) => (row.name === null ? [] : [row.name])),
  };
}

/**
 * Keeps a copy of every table that holds rows right after migrating: data a migration seeds, such
 * as the starting Stages and the settings row, which `resetDatabase` puts back.
 */
async function keepSeeds(db: Db): Promise<void> {
  const { schema, tables } = await testTables(db);
  const seeds = seedSchema(schema);
  await sql`create schema ${sql.id(seeds)}`.execute(db);
  for (const name of tables) {
    const { rows } = await sql<{ seeded: boolean }>`
      select exists (select 1 from ${sql.id(schema, name)}) as seeded
    `.execute(db);
    if (rows[0]?.seeded === true) {
      await sql`create table ${sql.id(seeds, name)} as table ${sql.id(schema, name)}`.execute(db);
    }
  }
}

/**
 * Brings the test's schema back to how its migrations leave it, so each test starts from the same
 * database: empties every table except the migration record, then puts back the data the
 * migrations seeded. Tables are found at run time: a new migration needs no change here.
 */
export async function resetDatabase(db: Db): Promise<void> {
  const { schema, tables } = await testTables(db);
  if (tables.length === 0) return;
  await sql`truncate ${sql.join(tables.map((name) => sql.id(name)))}`.execute(db);

  const seeds = seedSchema(schema);
  const { rows } = await sql<{ name: string }>`
    select tablename as name from pg_tables where schemaname = ${seeds}
  `.execute(db);
  for (const { name } of rows) {
    await sql`insert into ${sql.id(schema, name)} table ${sql.id(seeds, name)}`.execute(db);
  }
}

/**
 * Creates an isolated, fully migrated schema so each test file starts from the database as its
 * migrations leave it, and files never see each other's data.
 */
export async function createMigratedSchema(url: string): Promise<{
  db: Db;
  cleanup: () => Promise<void>;
}> {
  const schema = await createEmptySchema(url);
  await migrate(schema.db, MIGRATIONS_DIR);
  await keepSeeds(schema.db);
  return schema;
}
