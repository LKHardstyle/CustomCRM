import {
  archivedInteractionPageSchema,
  historyPageSchema,
  interactionPageSchema,
  type DevSignIn,
} from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { sql } from "kysely";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.ts";
import { buildApp } from "../src/http/app.ts";
import { createEmptySchema, testDatabaseUrl } from "./db.ts";
import { CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const ADMIN: DevSignIn = {
  entraObjectId: "admin-before-archiving",
  displayName: "Ada Lovelace",
  email: "ada@example.com",
  role: "admin",
};
const ADA_ID = "11111111-1111-4111-8111-111111111111";
const GONE_CORP = "22222222-2222-4222-8222-222222222222";
const ACME = "33333333-3333-4333-8333-333333333333";
const GRACE = "44444444-4444-4444-8444-444444444444";
const ALAN = "55555555-5555-4555-8555-555555555555";
const AT_GONE_CORP = "66666666-6666-4666-8666-666666666666";
const AT_ACME = "77777777-7777-4777-8777-777777777777";
const ARCHIVED_AT = "2026-12-05T10:00:00.123Z";

/**
 * Companies could be archived before Interactions could (#49 to #53). Their Interactions stayed
 * active, only hidden while the Company was archived. Migration 0010 marks them as archived along
 * with their Company, at its archived_at, so that restoring the Company restores them too.
 */
describe.runIf(url)("archiving the Interactions of Companies archived before #53", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;
  let cookies: Record<string, string>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before Interactions could be archived: migrations up to 0009.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0010") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });

    await sql`
      insert into users (id, entra_object_id, display_name, email, role)
      values (${ADA_ID}, ${ADMIN.entraObjectId}, 'Ada Lovelace', 'ada@example.com', 'admin')
    `.execute(db);
    await sql`
      insert into companies (id, name, archived_at) values
        (${GONE_CORP}, 'Gone Corp', ${ARCHIVED_AT}),
        (${ACME}, 'Acme GmbH', null)
    `.execute(db);
    await sql`
      insert into contact_persons (id, company_id, first_name, last_name, archived_at, archived_along_with_company)
      values
        (${GRACE}, ${GONE_CORP}, 'Grace', 'Hopper', ${ARCHIVED_AT}, true),
        (${ALAN}, ${ACME}, 'Alan', 'Turing', null, null)
    `.execute(db);
    await sql`
      insert into interactions (id, company_id, kind, direction, outcome, happened_at, logged_by)
      values
        (${AT_GONE_CORP}, ${GONE_CORP}, 'call', 'outgoing', 'reached', '2026-12-01T09:00:00Z', ${ADA_ID}),
        (${AT_ACME}, ${ACME}, 'email', 'outgoing', 'reached', '2026-12-02T09:00:00Z', ${ADA_ID})
    `.execute(db);
    await sql`
      insert into interaction_contact_persons (interaction_id, contact_person_id)
      values (${AT_GONE_CORP}, ${GRACE}), (${AT_ACME}, ${ALAN})
    `.execute(db);
    await sql`
      insert into interaction_users (interaction_id, user_id)
      values (${AT_GONE_CORP}, ${ADA_ID}), (${AT_ACME}, ${ADA_ID})
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);

    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
    cookies = await signIn(app, ADMIN);
  });

  afterAll(async () => {
    await app.close();
    await cleanup();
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

  it("archives an archived Company's Interactions along with it, at its archived_at", async () => {
    const res = await call("GET", "/archived/interactions");
    expect(res.statusCode).toBe(200);
    const page = archivedInteractionPageSchema.parse(res.json());
    expect(page.items.map((i) => [i.id, i.archivedAt, i.archivedAlongWithCompany])).toEqual([
      [AT_GONE_CORP, new Date(ARCHIVED_AT).toISOString(), true],
    ]);
    expect(page.items[0]?.company).toEqual({ id: GONE_CORP, name: "Gone Corp", archived: true });

    // An active Company's stay active.
    const acme = interactionPageSchema.parse(
      (await call("GET", `/companies/${ACME}/interactions`)).json(),
    );
    expect(acme.items.map((i) => i.id)).toEqual([AT_ACME]);
  });

  it("invents no History entries for them", async () => {
    const res = await call("GET", `/interactions/${AT_GONE_CORP}/history`);
    expect(res.statusCode).toBe(200);
    expect(historyPageSchema.parse(res.json()).items).toEqual([]);
  });

  it("restores them along with their Company", async () => {
    const restore = await call("POST", `/companies/${GONE_CORP}/restore`, { version: 1 });
    expect(restore.statusCode).toBe(200);

    const page = interactionPageSchema.parse(
      (await call("GET", `/companies/${GONE_CORP}/interactions`)).json(),
    );
    expect(page.items.map((i) => i.id)).toEqual([AT_GONE_CORP]);
    expect(
      archivedInteractionPageSchema.parse((await call("GET", "/archived/interactions")).json()),
    ).toEqual({ items: [], total: 0 });
  });
});
