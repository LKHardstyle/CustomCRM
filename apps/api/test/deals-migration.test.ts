import { companySchema, historyPageSchema } from "@customcrm/shared";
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

const ACME = "33333333-3333-4333-8333-333333333333";
const GLOBEX = "44444444-4444-4444-8444-444444444444";

/**
 * Migration 0015 adds Deals (#83): every Relationship that exists when it runs comes through set
 * by hand, and no History is invented for it.
 */
describe.runIf(url)("Relationships from before Deals", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before Deals: migrations up to 0014.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0015") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });
    await sql`
      insert into companies (id, name) values (${ACME}, 'Acme GmbH'), (${GLOBEX}, 'Globex')
    `.execute(db);
    await sql`
      insert into company_relationships (company_id, relationship)
      values (${ACME}, 'customer'), (${ACME}, 'partner'), (${ACME}, 'former-supplier')
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });

  async function get(path: string) {
    const res = await app.inject({
      method: "GET",
      url: `/api${path}`,
      headers: CSRF,
      cookies: await signIn(app, ADA),
    });
    expect(res.statusCode).toBe(200);
    return res.json<unknown>();
  }

  it("keeps every existing Relationship, set by hand, and writes no History for it", async () => {
    const acme = companySchema.parse(await get(`/companies/${ACME}`));
    expect(acme.relationships).toEqual(["customer", "partner", "former-supplier"]);
    expect(acme.relationshipsSetByHand).toEqual(["customer", "partner", "former-supplier"]);
    expect(historyPageSchema.parse(await get(`/companies/${ACME}/history`)).items).toEqual([]);

    const globex = companySchema.parse(await get(`/companies/${GLOBEX}`));
    expect(globex.relationships).toEqual([]);
    expect(globex.relationshipsSetByHand).toEqual([]);
  });
});
