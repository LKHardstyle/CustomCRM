import { searchDropdownSchema, type Company, type SearchDropdown } from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, resetDatabase, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

describe.runIf(url)("Search", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;
  let cookies: Record<string, string>;

  beforeAll(async () => {
    ({ db, cleanup } = await createMigratedSchema(url ?? ""));
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });
  beforeEach(async () => {
    await resetDatabase(db);
    // Searching is open to every User; an Admin is needed here only to archive and restore.
    cookies = await signIn(app, { ...ADA, role: "admin" });
  });

  function call(
    method: "GET" | "POST" | "PATCH",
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

  async function createCompany(name: string, body: Record<string, unknown> = {}): Promise<Company> {
    const res = await call("POST", "/companies", { name, ...body });
    expect(res.statusCode).toBe(201);
    return res.json<Company>();
  }

  async function search(q: string): Promise<SearchDropdown> {
    const res = await call("GET", `/search?${new URLSearchParams({ q }).toString()}`);
    expect(res.statusCode).toBe(200);
    return searchDropdownSchema.parse(res.json());
  }

  /** The titles of the Companies a query finds, in the order the dropdown shows them. */
  async function companiesFound(q: string): Promise<string[]> {
    const { groups } = await search(q);
    const byKind = new Map(groups.map((group) => [group.kind, group]));
    return byKind.get("company")?.results.map((r) => r.title) ?? [];
  }

  describe("matching Companies", () => {
    it("finds a Company when every query word starts a word of its name", async () => {
      await createCompany("Globex Supplies");
      await createCompany("Definitive");
      expect(await companiesFound("glo sup")).toEqual(["Globex Supplies"]);
      expect(await companiesFound("glo xyz")).toEqual([]);
      expect(await companiesFound("ini")).toEqual([]);
    });
  });
});
