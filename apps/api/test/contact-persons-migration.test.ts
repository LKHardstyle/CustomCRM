import type { Company, ContactPerson } from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { sql } from "kysely";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "../src/db/database.ts";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.ts";
import { buildApp } from "../src/http/app.ts";
import { createTestDb, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const COMPANY_ID = "11111111-1111-4111-8111-111111111111";
const ACTIVE_ID = "22222222-2222-4222-8222-222222222222";
const ARCHIVED_ID = "33333333-3333-4333-8333-333333333333";

/**
 * Contact persons were stored as "employees" until migration 0003. A database that already
 * holds them must keep every one of them, with its rules, after the rename.
 */
describe.runIf(url)("renaming employees to Contact persons in the database", () => {
  let app: FastifyInstance;
  let db: Db;
  let schema: string;
  let cookies: Record<string, string>;

  beforeAll(async () => {
    schema = `test_${crypto.randomUUID().replaceAll("-", "")}`;
    const admin = createTestDb(url ?? "");
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await admin.destroy();
    const scoped = new URL(url ?? "");
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());

    // The database as it was before the rename: migrations 0001 and 0002 only.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0003") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });

    await sql`
      insert into companies (id, name) values (${COMPANY_ID}, 'Acme GmbH')
    `.execute(db);
    await sql`
      insert into employees (id, company_id, first_name, last_name, email, job_title, version)
      values (${ACTIVE_ID}, ${COMPANY_ID}, 'Ada', 'Lovelace', 'ada@example.com', 'CTO', 3)
    `.execute(db);
    await sql`
      insert into employees (id, company_id, first_name, last_name, email, archived_at)
      values (${ARCHIVED_ID}, ${COMPANY_ID}, 'Grace', 'Hopper', 'grace@example.com', now())
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);

    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
    cookies = await signIn(app, { ...ADA, role: "admin" });
  });

  afterAll(async () => {
    await app.close();
    await sql`drop schema ${sql.id(schema)} cascade`.execute(db);
    await db.destroy();
  });

  function call(
    method: "GET" | "POST",
    path: string,
    payload?: object,
  ): Promise<LightMyRequestResponse> {
    return app.inject({
      method,
      url: `/api${path}`,
      headers: CSRF,
      cookies,
      ...(payload === undefined ? {} : { payload }),
    });
  }

  it("keeps an active Contact person, with every field and their version", async () => {
    const res = await call("GET", `/contact-persons/${ACTIVE_ID}`);
    expect(res.statusCode).toBe(200);
    expect(res.json<ContactPerson>()).toMatchObject({
      id: ACTIVE_ID,
      companyId: COMPANY_ID,
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      jobTitle: "CTO",
      version: 3,
    });
  });

  it("keeps an archived Contact person archived", async () => {
    expect((await call("GET", `/contact-persons/${ARCHIVED_ID}`)).statusCode).toBe(404);
    const company = await call("GET", `/companies/${COMPANY_ID}`);
    expect(company.json<Company>().contactPersonCount).toBe(1);
  });

  it("still refuses a second active Contact person with the same email address", async () => {
    const taken = await call("POST", `/companies/${COMPANY_ID}/contact-persons`, {
      firstName: "Augusta",
      lastName: "King",
      email: "ada@example.com",
    });
    expect(taken.statusCode).toBe(409);

    // The archived Contact person's address is free again, as before the rename.
    const free = await call("POST", `/companies/${COMPANY_ID}/contact-persons`, {
      firstName: "Grace",
      lastName: "Brewster",
      email: "grace@example.com",
    });
    expect(free.statusCode).toBe(201);
  });
});
