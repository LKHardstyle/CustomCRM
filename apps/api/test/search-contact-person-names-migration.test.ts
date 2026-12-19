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
const PETERSON = "44444444-4444-4444-8444-444444444444";

/**
 * Migration 0031 gives a Contact person both name orders (#64): one created before it ranks as the
 * exact name for last name, then first name, after it.
 */
describe.runIf(url)("Contact persons' names in both orders, for those created before 0031", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was with one name order: migrations up to 0030.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0031") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });
    await sql`insert into companies (id, name) values (${INITECH}, 'Initech')`.execute(db);
    await sql`
      insert into contact_persons (id, company_id, first_name, last_name)
      values (${PETERSON}, ${INITECH}, 'Gibbons', 'Peterson'), (${PETER}, ${INITECH}, 'Peter', 'Gibbons')
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });

  it("ranks an existing Contact person's last name, then first name, as the exact name", async () => {
    const cookies = await signIn(app, ADA);
    const res = await app.inject({
      method: "GET",
      url: `/api/search?${new URLSearchParams({ q: "gibbons peter" }).toString()}`,
      headers: CSRF,
      cookies,
    });
    const { groups } = searchDropdownSchema.parse(res.json());
    expect(groups.flatMap((group) => group.results.map((result) => result.id))).toEqual([
      PETER,
      PETERSON,
    ]);
  });
});
