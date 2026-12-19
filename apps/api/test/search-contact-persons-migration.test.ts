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

const INITECH = "11111111-1111-4111-8111-111111111111";
const PETER = "33333333-3333-4333-8333-333333333333";
const ARCHIVED = "44444444-4444-4444-8444-444444444444";

/** Migration 0026 adds Contact persons to Search (#97): those created before it are found after it. */
describe.runIf(url)("Search for Contact persons created before #97", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before Contact persons were searchable: migrations up to 0025.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0026") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });
    await sql`insert into companies (id, name) values (${INITECH}, 'Initech')`.execute(db);
    await sql`
      insert into contact_persons
        (id, company_id, first_name, last_name, phone, archived_at, archived_along_with_company)
      values
        (${PETER}, ${INITECH}, 'Peter', 'Gibbons', '+49 (30) 12-34', null, null),
        (${ARCHIVED}, ${INITECH}, 'Peter', 'Gibbons-Alt', null, now(), false)
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });

  it("finds an existing Contact person, but not an archived one", async () => {
    const cookies = await signIn(app, ADA);
    for (const q of ["gibbons", "+49 30 1234"]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/search?${new URLSearchParams({ q }).toString()}`,
        headers: CSRF,
        cookies,
      });
      expect(searchDropdownSchema.parse(res.json()).groups, q).toEqual([
        {
          kind: "contact_person",
          total: 1,
          results: [
            {
              kind: "contact_person",
              id: PETER,
              title: "Peter Gibbons",
              company: { id: INITECH, name: "Initech" },
              state: null,
            },
          ],
        },
      ]);
    }
  });
});
