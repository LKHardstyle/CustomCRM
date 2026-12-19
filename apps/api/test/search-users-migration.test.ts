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

const GIBBONS = "33333333-3333-4333-8333-333333333333";
const BOLTON = "44444444-4444-4444-8444-444444444444";

/** Migration 0025 adds Users to Search (#102): Users who existed before it are found after it. */
describe.runIf(url)("Search for Users who existed before #102", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before Users were searched: migrations up to 0024.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0025") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });
    await sql`
      insert into users (id, entra_object_id, display_name, email, role, deactivated_at)
      values
        (${GIBBONS}, 'entra-gibbons', 'Peter Gibbons', 'peter@example.com', 'member', null),
        (${BOLTON}, 'entra-bolton', 'Michael Bolton', 'michael@example.com', 'admin', now())
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });

  it("finds an existing User, and a Deactivated one marked Deactivated", async () => {
    const cookies = await signIn(app, ADA);
    const found = async (q: string): Promise<unknown> => {
      const res = await app.inject({
        method: "GET",
        url: `/api/search?q=${q}`,
        headers: CSRF,
        cookies,
      });
      return searchDropdownSchema.parse(res.json()).groups;
    };
    expect(await found("gibbons")).toEqual([
      {
        kind: "user",
        total: 1,
        results: [
          { kind: "user", id: GIBBONS, title: "Peter Gibbons", company: null, state: null },
        ],
      },
    ]);
    expect(await found("bolton")).toEqual([
      {
        kind: "user",
        total: 1,
        results: [
          {
            kind: "user",
            id: BOLTON,
            title: "Michael Bolton",
            company: null,
            state: "deactivated",
          },
        ],
      },
    ]);
  });
});
