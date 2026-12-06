import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.ts";
import { createTestDb, testDatabaseUrl } from "./db.ts";

const url = testDatabaseUrl();

describe.runIf(url)("migrate", () => {
  let db: Kysely<unknown>;
  let dir: string;
  let schema: string;

  beforeEach(async () => {
    schema = `test_${crypto.randomUUID().replaceAll("-", "")}`;
    const admin = createTestDb(url ?? "");
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await admin.destroy();
    const u = new URL(url ?? "");
    u.searchParams.set("options", `-c search_path=${schema}`);
    db = createTestDb(u.toString());
    dir = await mkdtemp(join(tmpdir(), "migrations-"));
  });

  afterEach(async () => {
    await sql`drop schema ${sql.id(schema)} cascade`.execute(db);
    await db.destroy();
    await rm(dir, { recursive: true });
  });

  it("applies pending migrations in order, once", async () => {
    await writeFile(join(dir, "0002_b.sql"), "insert into t values (2);");
    await writeFile(join(dir, "0001_a.sql"), "create table t (n int); insert into t values (1);");

    expect(await migrate(db, dir)).toEqual({ applied: ["0001_a.sql", "0002_b.sql"] });
    expect(await migrate(db, dir)).toEqual({ applied: [] });

    const { rows } = await sql<{ n: number }>`select n from t order by n`.execute(db);
    expect(rows.map((r) => r.n)).toEqual([1, 2]);
  });

  it("rolls back a failing migration completely", async () => {
    await writeFile(join(dir, "0001_a.sql"), "create table t (n int); select 1/0;");
    await expect(migrate(db, dir)).rejects.toThrow();
    const { rows } = await sql<{ c: string }>`
      select count(*)::text as c from information_schema.tables
      where table_schema = ${schema} and table_name = 't'
    `.execute(db);
    expect(rows[0]?.c).toBe("0");
  });

  it("refuses to run when an applied migration was edited", async () => {
    await writeFile(join(dir, "0001_a.sql"), "create table t (n int);");
    await migrate(db, dir);
    await writeFile(join(dir, "0001_a.sql"), "create table t (n bigint);");
    await expect(migrate(db, dir)).rejects.toThrow(/modified/);
  });

  it("rejects badly named files", async () => {
    await writeFile(join(dir, "add-table.sql"), "select 1;");
    await expect(migrate(db, dir)).rejects.toThrow(/Invalid migration file names/);
  });
});
