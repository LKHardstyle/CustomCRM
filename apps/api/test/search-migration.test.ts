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

const MUELLER = "33333333-3333-4333-8333-333333333333";
const ARCHIVED = "44444444-4444-4444-8444-444444444444";

/** Migration 0024 adds Search (#96): Companies created before it are found after it. */
describe.runIf(url)("Search for Companies created before #96", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before Search: migrations up to 0023.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0024") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });
    await sql`
      insert into companies (id, name, city, archived_at)
      values (${MUELLER}, 'Müller GmbH', 'Köln', null), (${ARCHIVED}, 'Müller Alt', null, now())
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });

  it("finds an existing Company, but not an archived one", async () => {
    const cookies = await signIn(app, ADA);
    for (const q of ["mueller", "koeln"]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/search?q=${q}`,
        headers: CSRF,
        cookies,
      });
      expect(searchDropdownSchema.parse(res.json()).groups).toEqual([
        {
          kind: "company",
          total: 1,
          results: [
            { kind: "company", id: MUELLER, title: "Müller GmbH", company: null, state: null },
          ],
        },
      ]);
    }
  });
});
