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

const ADA_ID = "11111111-1111-4111-8111-111111111111";
const INITECH = "22222222-2222-4222-8222-222222222222";
const OPEN = "33333333-3333-4333-8333-333333333333";
const DONE = "44444444-4444-4444-8444-444444444444";
const ARCHIVED = "55555555-5555-4555-8555-555555555555";

/** Migration 0027 adds Follow-ups to Search (#99): those planned before it are found after it. */
describe.runIf(url)("Search for Follow-ups planned before #99", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before: migrations up to 0026.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0027") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });
    await sql`
      insert into users (id, entra_object_id, display_name, email, role)
      values (${ADA_ID}, 'someone-else', 'Ada Lovelace', 'ada@example.com', 'member')
    `.execute(db);
    await sql`insert into companies (id, name) values (${INITECH}, 'Initech')`.execute(db);
    await sql`
      insert into follow_ups
        (id, company_id, description, due_on, created_by, done_at, done_by, archived_at,
         archived_along_with_company)
      values
        (${OPEN}, ${INITECH}, 'Send the Angebot later', '2027-01-15', ${ADA_ID},
         null, null, null, null),
        (${DONE}, ${INITECH}, 'Send the Angebot', '2026-12-01', ${ADA_ID},
         now(), ${ADA_ID}, null, null),
        (${ARCHIVED}, ${INITECH}, 'Send the Angebot again', '2026-12-01', ${ADA_ID},
         null, null, now(), false)
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });

  it("finds existing Follow-ups, Done ones marked and ranked below, but not archived ones", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/search?q=angebot",
      headers: CSRF,
      cookies: await signIn(app, ADA),
    });
    expect(res.statusCode).toBe(200);
    expect(searchDropdownSchema.parse(res.json()).groups).toEqual([
      {
        kind: "follow-up",
        total: 2,
        results: [
          {
            kind: "follow-up",
            id: OPEN,
            title: "Send the Angebot later",
            company: { id: INITECH, name: "Initech" },
            state: null,
            dueDate: "2027-01-15",
          },
          {
            kind: "follow-up",
            id: DONE,
            title: "Send the Angebot",
            company: { id: INITECH, name: "Initech" },
            state: "done",
            dueDate: "2026-12-01",
          },
        ],
      },
    ]);
  });
});
