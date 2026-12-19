import { searchDropdownSchema, type SearchDropdown } from "@customcrm/shared";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.ts";
import { buildApp } from "../src/http/app.ts";
import { createEmptySchema, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const CREATOR = "11111111-1111-4111-8111-111111111111";
const LICENCE = "22222222-2222-4222-8222-222222222222";
const OLD_LICENCE = "33333333-3333-4333-8333-333333333333";
const PAPER = "44444444-4444-4444-8444-444444444444";
const MERGED = "55555555-5555-4555-8555-555555555555";

/** Migration 0026 adds Products and Supplies to Search (#100): those that exist are found. */
describe.runIf(url)("Search for Products and Supplies created before #100", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before: migrations up to 0024.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0026") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });
    await sql`
      insert into users (id, entra_object_id, display_name, email, role)
      values (${CREATOR}, 'creator', 'Cleo Creator', 'cleo@example.com', 'admin')
    `.execute(db);
    await sql`
      insert into products (id, name, price, retired_at)
      values (${LICENCE}, 'Licence', 100, null), (${OLD_LICENCE}, 'Licence Classic', 100, now())
    `.execute(db);
    await sql`
      insert into supplies (id, unit, created_by, merged_into)
      values (${PAPER}, 'box', ${CREATOR}, null), (${MERGED}, 'box', ${CREATOR}, ${PAPER})
    `.execute(db);
    // The merged Supply's names moved to the one that stays.
    await sql`
      insert into supply_names (supply_id, name, is_primary)
      values (${PAPER}, 'Printer paper', true), (${PAPER}, 'Kopierpapier', false)
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });

  async function search(q: string): Promise<SearchDropdown> {
    const cookies = await signIn(app, ADA);
    const res = await app.inject({
      method: "GET",
      url: `/api/search?q=${q}`,
      headers: CSRF,
      cookies,
    });
    expect(res.statusCode).toBe(200);
    return searchDropdownSchema.parse(res.json());
  }

  it("finds existing Products, a retired one marked Retired", async () => {
    expect((await search("licence")).groups).toEqual([
      {
        kind: "product",
        total: 2,
        results: [
          { kind: "product", id: LICENCE, title: "Licence", company: null, state: null },
          {
            kind: "product",
            id: OLD_LICENCE,
            title: "Licence Classic",
            company: null,
            state: "retired",
          },
        ],
      },
    ]);
  });

  it("finds an existing Supply by any of its names, and never a merged one", async () => {
    for (const q of ["printer", "kopier"]) {
      expect((await search(q)).groups).toEqual([
        {
          kind: "supply",
          total: 1,
          results: [
            { kind: "supply", id: PAPER, title: "Printer paper", company: null, state: null },
          ],
        },
      ]);
    }
  });
});
