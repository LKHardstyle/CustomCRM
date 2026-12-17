import { historyPageSchema } from "@customcrm/shared";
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
const GLOBEX = "44444444-4444-4444-8444-444444444444";
const LICENCE = "55555555-5555-4555-8555-555555555555";
const DEAL = "66666666-6666-4666-8666-666666666666";

/**
 * Migration 0016 adds Contracts (#85) and a Contract as the cause of a Relationship change. The
 * History written before it, Deals' and the Relationship changes they caused, reads as before.
 */
describe.runIf(url)("History from before Contracts", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before Contracts: migrations up to 0015.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0016") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });
    await sql`
      insert into users (id, entra_object_id, display_name, email, role)
      values (${ADA_ID}, ${ADA.entraObjectId}, 'Ada Lovelace', 'ada@example.com', 'member')
    `.execute(db);
    await sql`insert into companies (id, name) values (${GLOBEX}, 'Globex')`.execute(db);
    await sql`insert into products (id, name, price) values (${LICENCE}, 'Licence', 49900)`.execute(
      db,
    );
    await sql`
      insert into deals (id, company_id, title, expected_close_on, stage_id, created_by)
      select ${DEAL}, ${GLOBEX}, 'Licences', '2027-01-31', id, ${ADA_ID} from stages
      where position = 1
    `.execute(db);
    await sql`
      insert into history_entries (deal_id, kind, user_id, changes)
      values (${DEAL}, 'created', ${ADA_ID}, '[{"field":"title","old":null,"new":"Licences"}]')
    `.execute(db);
    await sql`
      insert into history_entries (company_id, kind, user_id, changes, cause_deal_id)
      values (${GLOBEX}, 'edited', ${ADA_ID},
        '[{"field":"relationships","old":null,"new":"prospect"}]', ${DEAL})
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

  it("keeps a Relationship change's Deal as its cause, and the Deal's own History", async () => {
    const company = historyPageSchema.parse(await get(`/companies/${GLOBEX}/history`));
    expect(company.items.map((entry) => entry.cause)).toEqual([{ kind: "deal", id: DEAL }]);

    const deal = historyPageSchema.parse(await get(`/deals/${DEAL}/history`));
    expect(deal.items.map((entry) => entry.changes)).toEqual([
      [{ field: "title", old: null, new: "Licences" }],
    ]);
  });
});
