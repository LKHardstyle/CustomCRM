import { sql } from "kysely";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.ts";
import { createEmptySchema, testDatabaseUrl } from "./db.ts";

const url = testDatabaseUrl();

const ARCHIVED_COMPANY = "11111111-1111-4111-8111-111111111111";
const ACTIVE_COMPANY = "22222222-2222-4222-8222-222222222222";
const ALONG_WITH = "33333333-3333-4333-8333-333333333333";
const ON_THEIR_OWN_BEFORE = "44444444-4444-4444-8444-444444444444";
const ON_THEIR_OWN_ACTIVE_COMPANY = "55555555-5555-4555-8555-555555555555";
const ACTIVE = "66666666-6666-4666-8666-666666666666";

/**
 * Before migration 0004 nothing recorded whether an archived Contact person was archived on
 * their own or along with their Company. The migration infers it: a Company's archive ran in one
 * transaction, so those archived along with it share its archived_at exactly.
 *
 * Restoring (a later step) is what acts on this, and no route shows archived Contact persons
 * yet, so this reads the column itself.
 */
describe.runIf(url)("recording how earlier Contact persons were archived", () => {
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before History: migrations up to 0003.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0004") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });

    const archivedAt = "2026-11-02T10:00:00.123456Z";
    await sql`
      insert into companies (id, name, archived_at) values
        (${ARCHIVED_COMPANY}, 'Gone Corp', ${archivedAt}),
        (${ACTIVE_COMPANY}, 'Acme GmbH', null)
    `.execute(db);
    await sql`
      insert into contact_persons (id, company_id, first_name, last_name, archived_at) values
        (${ALONG_WITH}, ${ARCHIVED_COMPANY}, 'Ada', 'Lovelace', ${archivedAt}),
        (${ON_THEIR_OWN_BEFORE}, ${ARCHIVED_COMPANY}, 'Grace', 'Hopper', '2026-10-01T08:00:00Z'),
        (${ON_THEIR_OWN_ACTIVE_COMPANY}, ${ACTIVE_COMPANY}, 'Alan', 'Turing', ${archivedAt}),
        (${ACTIVE}, ${ACTIVE_COMPANY}, 'Edsger', 'Dijkstra', null)
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);
  });

  afterAll(async () => {
    await cleanup();
  });

  it("marks only those archived at the very moment their Company was as archived along with it", async () => {
    const rows = await db
      .selectFrom("contact_persons")
      .select(["id", "archived_along_with_company"])
      .orderBy("id")
      .execute();
    expect(rows).toEqual([
      { id: ALONG_WITH, archived_along_with_company: true },
      { id: ON_THEIR_OWN_BEFORE, archived_along_with_company: false },
      { id: ON_THEIR_OWN_ACTIVE_COMPANY, archived_along_with_company: false },
      { id: ACTIVE, archived_along_with_company: null },
    ]);
  });

  it("starts History empty, inventing no entries for earlier records", async () => {
    const entries = await db.selectFrom("history_entries").select("id").execute();
    expect(entries).toEqual([]);
  });
});
