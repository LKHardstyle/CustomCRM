import { searchDropdownSchema } from "@customcrm/shared";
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

const GLOBEX = "11111111-1111-4111-8111-111111111111";
const MARIA = "22222222-2222-4222-8222-222222222222";
const LOGGER = "33333333-3333-4333-8333-333333333333";
const FOUND = "44444444-4444-4444-8444-444444444444";
const ARCHIVED = "55555555-5555-4555-8555-555555555555";
const WITHOUT_SUMMARY = "66666666-6666-4666-8666-666666666666";

/** Migration 0028 adds Interactions to Search (#98): those logged before it are found after it. */
describe.runIf(url)("Search for Interactions logged before #98", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before Interactions could be searched: migrations up to 0027.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0028") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });
    await sql`
      insert into companies (id, name) values (${GLOBEX}, 'Globex')
    `.execute(db);
    await sql`
      insert into contact_persons (id, company_id, first_name, last_name)
      values (${MARIA}, ${GLOBEX}, 'Maria', 'Schmidt')
    `.execute(db);
    await sql`
      insert into users (id, entra_object_id, display_name, email, role)
      values (${LOGGER}, 'logger', 'Lena Logger', 'lena@example.com', 'member')
    `.execute(db);
    await sql`
      insert into interactions
        (id, company_id, kind, direction, outcome, happened_at, summary, logged_by,
         archived_at, archived_along_with_company)
      values
        (${FOUND}, ${GLOBEX}, 'call', 'outgoing', 'reached', '2026-12-01T10:00:00Z',
         'Müller asked for a quote.', ${LOGGER}, null, null),
        (${ARCHIVED}, ${GLOBEX}, 'call', 'outgoing', 'reached', '2026-12-02T10:00:00Z',
         'Another quote.', ${LOGGER}, now(), false),
        (${WITHOUT_SUMMARY}, ${GLOBEX}, 'email', 'incoming', 'reached', '2026-12-03T10:00:00Z',
         null, ${LOGGER}, null, null)
    `.execute(db);
    await sql`
      insert into interaction_contact_persons (interaction_id, contact_person_id)
      values (${FOUND}, ${MARIA}), (${ARCHIVED}, ${MARIA}), (${WITHOUT_SUMMARY}, ${MARIA})
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });

  it("finds an existing Interaction by its summary, but not an archived one", async () => {
    const cookies = await signIn(app, ADA);
    for (const q of ["mueller", "quote"]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/search?q=${q}`,
        headers: CSRF,
        cookies,
      });
      const { groups } = searchDropdownSchema.parse(res.json());
      expect(groups).toMatchObject([
        { kind: "interaction", total: 1, results: [{ id: FOUND, company: { name: "Globex" } }] },
      ]);
    }
  });
});
