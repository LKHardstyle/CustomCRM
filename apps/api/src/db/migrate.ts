import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql, type Kysely } from "kysely";

/** Arbitrary constant so concurrent deploys never run migrations at the same time. */
const MIGRATION_LOCK_ID = 727_001;
const FILE_PATTERN = /^\d{4}_[a-z0-9_]+\.sql$/;

export interface MigrationResult {
  applied: string[];
}

/**
 * Applies plain-SQL migrations in filename order, each in its own transaction.
 *
 * - Files must be named `NNNN_description.sql`.
 * - Applied migrations are recorded with a SHA-256 checksum. Editing a migration that
 *   has already run is an error: write a new migration instead.
 * - A Postgres advisory lock serialises concurrent runs.
 */
export async function migrate<DB>(db: Kysely<DB>, directory: string): Promise<MigrationResult> {
  const files = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
  const invalid = files.filter((name) => !FILE_PATTERN.test(name));
  if (invalid.length > 0) {
    throw new Error(`Invalid migration file names: ${invalid.join(", ")}`);
  }

  return db.connection().execute(async (conn) => {
    await sql`select pg_advisory_lock(${MIGRATION_LOCK_ID})`.execute(conn);
    try {
      await sql`
        create table if not exists schema_migrations (
          name text primary key,
          checksum text not null,
          applied_at timestamptz not null default now()
        )
      `.execute(conn);

      const { rows } = await sql<{ name: string; checksum: string }>`
        select name, checksum from schema_migrations
      `.execute(conn);
      const done = new Map(rows.map((row) => [row.name, row.checksum]));

      for (const name of done.keys()) {
        if (!files.includes(name)) {
          throw new Error(`Migration ${name} was applied but its file is missing`);
        }
      }

      const applied: string[] = [];
      for (const name of files) {
        const body = await readFile(join(directory, name), "utf8");
        const checksum = createHash("sha256").update(body).digest("hex");
        const previous = done.get(name);
        if (previous !== undefined) {
          if (previous !== checksum) {
            throw new Error(`Migration ${name} was modified after it was applied`);
          }
          continue;
        }
        await conn.transaction().execute(async (trx) => {
          await sql.raw(body).execute(trx);
          await sql`
            insert into schema_migrations (name, checksum) values (${name}, ${checksum})
          `.execute(trx);
        });
        applied.push(name);
      }
      return { applied };
    } finally {
      await sql`select pg_advisory_unlock(${MIGRATION_LOCK_ID})`.execute(conn);
    }
  });
}

export const MIGRATIONS_DIR = join(import.meta.dirname, "migrations");
