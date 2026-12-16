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

/**
 * Migration 0012 adds Relationships (#67): existing Companies start with none, and no History is
 * invented.
 */
describe.runIf(url)("Relationships for Companies created before #67", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before Relationships: migrations up to 0011.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0012") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });
    await sql`insert into companies (id, name) values (${ACME}, 'Acme GmbH')`.execute(db);

    await migrate(db, MIGRATIONS_DIR);
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });

  it("gives an existing Company no Relationships and writes no History for it", async () => {
    const cookies = await signIn(app, ADA);
    const company = await app.inject({
      method: "GET",
      url: `/api/companies/${ACME}`,
      headers: CSRF,
      cookies,
    });
    expect(companySchema.parse(company.json()).relationships).toEqual([]);

    const history = await app.inject({
      method: "GET",
      url: `/api/companies/${ACME}/history`,
      headers: CSRF,
      cookies,
    });
    expect(historyPageSchema.parse(history.json()).items).toEqual([]);
  });
});
