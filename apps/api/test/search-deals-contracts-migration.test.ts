import { searchDropdownSchema, type SearchDropdown } from "@customcrm/shared";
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

const CREATOR = "11111111-1111-4111-8111-111111111111";
const ACME = "22222222-2222-4222-8222-222222222222";
const LICENCE = "33333333-3333-4333-8333-333333333333";
const OPEN_DEAL = "44444444-4444-4444-8444-444444444444";
const LOST_DEAL = "55555555-5555-4555-8555-555555555555";
const SALES = "66666666-6666-4666-8666-666666666666";
const PARTNERSHIP = "77777777-7777-4777-8777-777777777777";

/** The migration that adds Deals and Contracts to Search (#101): those that exist are found. */
describe.runIf(url)("Search for Deals and Contracts created before #101", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createEmptySchema(url ?? ""));

    // The database as it was before: migrations up to 0029.
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const name of await readdir(MIGRATIONS_DIR)) {
      if (name < "0030") await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    }
    await migrate(db, before);
    await rm(before, { recursive: true });
    await sql`
      insert into users (id, entra_object_id, display_name, email, role)
      values (${CREATOR}, 'creator', 'Cleo Creator', 'cleo@example.com', 'admin')
    `.execute(db);
    await sql`insert into companies (id, name) values (${ACME}, 'Acme GmbH')`.execute(db);
    await sql`insert into products (id, name, price) values (${LICENCE}, 'Licence', 100)`.execute(
      db,
    );
    await sql`
      insert into deals (id, company_id, title, expected_close_on, state, stage_id, created_by,
        decided_by, decided_at)
      values
        (${OPEN_DEAL}, ${ACME}, 'Expansion', '2027-01-31', 'open',
          (select id from stages order by position limit 1), ${CREATOR}, null, null),
        (${LOST_DEAL}, ${ACME}, 'Licence renewal', '2027-01-31', 'lost', null, ${CREATOR},
          ${CREATOR}, now())
    `.execute(db);
    await sql`
      insert into deal_lines (deal_id, product_id, position, quantity, price)
      values (${OPEN_DEAL}, ${LICENCE}, 1, 1, 100), (${LOST_DEAL}, ${LICENCE}, 1, 1, 100)
    `.execute(db);
    await sql`
      insert into contracts (id, company_id, kind, term, starts_on, ends_on, about, accomplishes,
        created_by)
      values
        (${SALES}, ${ACME}, 'sales', 'ongoing', '2026-01-01', null, null, null, ${CREATOR}),
        (${PARTNERSHIP}, ${ACME}, 'partnership', null, '2026-02-01', '2026-06-01',
          'Joint stand at the trade fair', 'More visitors', ${CREATOR})
    `.execute(db);
    await sql`
      insert into contract_lines (contract_id, product_id, position, quantity, price)
      values (${SALES}, ${LICENCE}, 1, 1, 100)
    `.execute(db);

    await migrate(db, MIGRATIONS_DIR);
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });

  async function search(q: string): Promise<SearchDropdown> {
    const cookies = await signIn(app, ADA);
    const res = await app.inject({
      method: "GET",
      url: `/api/search?q=${q}`,
      headers: CSRF,
      cookies,
    });
    expect(res.statusCode).toBe(200);
    return searchDropdownSchema.parse(res.json());
  }

  const company = { id: ACME, name: "Acme GmbH" };

  it("finds existing Deals by title and by their Products, a lost one marked Lost", async () => {
    const { groups } = await search("licence");
    expect(groups.find((g) => g.kind === "deal")).toEqual({
      kind: "deal",
      total: 2,
      results: [
        { kind: "deal", id: LOST_DEAL, title: "Licence renewal", company, state: "lost" },
        { kind: "deal", id: OPEN_DEAL, title: "Expansion", company, state: null },
      ],
    });
  });

  it("finds existing Contracts by their lines and their texts, an ended one marked Ended", async () => {
    const licence = await search("licence");
    expect(licence.groups.find((g) => g.kind === "contract")?.results).toEqual([
      {
        kind: "contract",
        id: SALES,
        title: "Ongoing sales Contract",
        company,
        state: null,
        contractKind: "sales",
        term: "ongoing",
        startDate: "2026-01-01",
        endDate: null,
      },
    ]);
    const fair = await search("trade");
    expect(fair.groups).toEqual([
      {
        kind: "contract",
        total: 1,
        results: [
          {
            kind: "contract",
            id: PARTNERSHIP,
            title: "Partnership Contract",
            company,
            state: "ended",
            contractKind: "partnership",
            term: null,
            startDate: "2026-02-01",
            endDate: "2026-06-01",
          },
        ],
      },
    ]);
  });
});
