import {
  isProblem,
  problemSchema,
  searchDropdownSchema,
  searchPageSchema,
  type Company,
  type ContactPerson,
  type Interaction,
  type SearchDropdown,
  type SearchPage,
} from "@customcrm/shared";
import { sql } from "kysely";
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

  async function createPerson(
    company: Company,
    firstName: string,
    lastName: string,
  ): Promise<ContactPerson> {
    const res = await call("POST", `/companies/${company.id}/contact-persons`, {
      firstName,
      lastName,
    });
    expect(res.statusCode).toBe(201);
    return res.json<ContactPerson>();
  }

  /** Archives a Contact person on their own, their Company staying active. */
  async function archivePerson(person: ContactPerson): Promise<void> {
    const res = await call("POST", `/contact-persons/${person.id}/archive`, {
      version: person.version,
    });
    expect(res.statusCode).toBe(204);
  }

  /** A record's search row as stored, with its physical place and the transaction that wrote it. */
  async function searchRow(recordId: string): Promise<unknown> {
    const { rows } = await sql`
      select ctid::text, xmin::text, s.* from search_entries s where record_id = ${recordId}
    `.execute(db);
    return rows;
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

  describe("ranking Companies", () => {
    it("puts an exact name first, then a name starting with the query, then a word of it", async () => {
      await createCompany("Big Initech");
      await createCompany("Initech Systems");
      await createCompany("Initech");
      expect(await companiesFound("initech")).toEqual([
        "Initech",
        "Initech Systems",
        "Big Initech",
      ]);
    });

    it("puts a match in the name before one in another field, and a typo last", async () => {
      await createCompany("Initeck Corp");
      await createCompany("Acme", { legalName: "Initech AG" });
      await createCompany("Big Initech");
      expect(await companiesFound("initech")).toEqual(["Big Initech", "Acme", "Initeck Corp"]);
    });

    it("orders equally good matches by name", async () => {
      await createCompany("Zeta Initech");
      await createCompany("Ärger Initech");
      await createCompany("Beta Initech");
      expect(await companiesFound("initech")).toEqual([
        "Ärger Initech",
        "Beta Initech",
        "Zeta Initech",
      ]);
    });

    it("shows the best 3 Companies with the number of all that match", async () => {
      for (const name of ["Initech A", "Initech B", "Initech C", "Initech D"]) {
        await createCompany(name);
      }
      const { groups } = await search("initech");
      expect(groups).toEqual([
        {
          kind: "company",
          total: 4,
          results: [
            expect.objectContaining({ kind: "company", title: "Initech A", company: null }),
            expect.objectContaining({ title: "Initech B", state: null }),
            expect.objectContaining({ title: "Initech C" }),
          ],
        },
      ]);
    });

    it("shows no group when nothing matches", async () => {
      await createCompany("Initech");
      expect(await search("globex")).toEqual({ shortcuts: [], groups: [] });
    });
  });

  describe("the results page", () => {
    async function searchPage(params: Record<string, string>): Promise<SearchPage> {
      const res = await call("GET", `/search?${new URLSearchParams(params).toString()}`);
      expect(res.statusCode).toBe(200);
      return searchPageSchema.parse(res.json());
    }

    it("pages through every match of a kind in rank order, with an exact total", async () => {
      await createCompany("Zeta Initech");
      await createCompany("Initech Systems");
      await createCompany("Acme", { legalName: "Initech AG" });
      await createCompany("Initech");
      await createCompany("Big Initech");
      await createCompany("Globex");

      const first = await searchPage({ q: "initech", type: "company", limit: "2" });
      expect(first.total).toBe(5);
      expect(first.items.map((r) => r.title)).toEqual(["Initech", "Initech Systems"]);

      const second = await searchPage({ q: "initech", type: "company", limit: "2", offset: "2" });
      expect(second.total).toBe(5);
      expect(second.items.map((r) => r.title)).toEqual(["Big Initech", "Zeta Initech"]);

      const last = await searchPage({ q: "initech", type: "company", limit: "2", offset: "4" });
      expect(last.items.map((r) => r.title)).toEqual(["Acme"]);
      expect(last.items[0]).toEqual(
        expect.objectContaining({ kind: "company", company: null, state: null }),
      );
    });

    it("shows 50 at a time unless told otherwise", async () => {
      for (let i = 0; i < 51; i++) await createCompany(`Initech ${String(i).padStart(2, "0")}`);
      const page = await searchPage({ q: "initech", type: "company" });
      expect(page.total).toBe(51);
      expect(page.items).toHaveLength(50);
    });

    it("gives each kind's total for the tabs, in the fixed kind order, none left out", async () => {
      const initech = await createCompany("Initech");
      await createCompany("Initech Systems");
      const person = await call("POST", `/companies/${initech.id}/contact-persons`, {
        firstName: "Ina",
        lastName: "Initech",
      });
      expect(person.statusCode).toBe(201);
      await signIn(app, {
        entraObjectId: "6f1c2c1e-0000-4000-8000-000000000001",
        displayName: "Bill Initech",
        email: "bill@example.com",
        role: "member",
      });
      const page = await searchPage({ q: "initech", type: "company" });
      expect(page.kinds).toEqual([
        { kind: "company", total: 2 },
        { kind: "contact-person", total: 1 },
        { kind: "deal", total: 0 },
        { kind: "contract", total: 0 },
        { kind: "follow-up", total: 0 },
        { kind: "interaction", total: 0 },
        { kind: "product", total: 0 },
        { kind: "supply", total: 0 },
        { kind: "user", total: 1 },
      ]);
      const people = await searchPage({ q: "initech", type: "contact-person" });
      expect(people.items.map((r) => r.title)).toEqual(["Ina Initech"]);
      const users = await searchPage({ q: "initech", type: "user" });
      expect(users.items.map((r) => r.title)).toEqual(["Bill Initech"]);
      expect(users.kinds).toEqual(page.kinds);

      const none = await searchPage({ q: "globex", type: "company" });
      expect(none).toEqual({
        items: [],
        total: 0,
        kinds: [
          { kind: "company", total: 0 },
          { kind: "contact-person", total: 0 },
          { kind: "deal", total: 0 },
          { kind: "contract", total: 0 },
          { kind: "follow-up", total: 0 },
          { kind: "interaction", total: 0 },
          { kind: "product", total: 0 },
          { kind: "supply", total: 0 },
          { kind: "user", total: 0 },
        ],
      });
    });

    it("never finds an archived Company", async () => {
      const company = await createCompany("Initech");
      await createCompany("Initech Systems");
      const archived = await call("POST", `/companies/${company.id}/archive`, {
        version: company.version,
      });
      expect(archived.statusCode).toBe(204);
      const page = await searchPage({ q: "initech", type: "company" });
      expect(page.items.map((r) => r.title)).toEqual(["Initech Systems"]);
      expect(page.kinds).toEqual([
        { kind: "company", total: 1 },
        { kind: "contact-person", total: 0 },
        { kind: "deal", total: 0 },
        { kind: "contract", total: 0 },
        { kind: "follow-up", total: 0 },
        { kind: "interaction", total: 0 },
        { kind: "product", total: 0 },
        { kind: "supply", total: 0 },
        { kind: "user", total: 0 },
      ]);
    });

    it.each([
      ["limit", { limit: "10" }],
      ["offset", { offset: "10" }],
      ["includeArchived", { includeArchived: "true" }],
    ])("is a validation problem when %s comes without type", async (key, extra) => {
      const res = await call(
        "GET",
        `/search?${new URLSearchParams({ q: "ini", ...extra }).toString()}`,
      );
      expect(res.statusCode).toBe(400);
      const problem = problemSchema.parse(res.json());
      if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
      expect(problem.errors.map((e) => e.path)).toEqual([`/${key}`]);
    });

    it.each([
      ["an unknown type", { type: "spaceship" }, "/type"],
      // Names every object has: never dispatched to as a kind's loader.
      ["the type constructor", { type: "constructor" }, "/type"],
      ["the type __proto__", { type: "__proto__" }, "/type"],
      ["the type toString", { type: "toString" }, "/type"],
      ["a limit over 100", { type: "company", limit: "101" }, "/limit"],
      ["a negative offset", { type: "company", offset: "-1" }, "/offset"],
      [
        "includeArchived other than true or false",
        { type: "company", includeArchived: "yes" },
        "/includeArchived",
      ],
    ])("is a validation problem for %s", async (_, extra, path) => {
      const res = await call(
        "GET",
        `/search?${new URLSearchParams({ q: "ini", ...extra }).toString()}`,
      );
      expect(res.statusCode).toBe(400);
      const problem = problemSchema.parse(res.json());
      if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
      expect(problem.errors.map((e) => e.path)).toEqual([path]);
    });
  });

  describe("include archived", () => {
    /** The results page's titles and state markers for `q`, archived records included. */
    async function withArchived(q: string, type = "company"): Promise<SearchPage> {
      const params = new URLSearchParams({ q, type, includeArchived: "true" });
      const res = await call("GET", `/search?${params.toString()}`);
      expect(res.statusCode).toBe(200);
      return searchPageSchema.parse(res.json());
    }

    const shown = (page: SearchPage) => page.items.map((r) => [r.title, r.state]);

    async function archive(company: Company): Promise<void> {
      const res = await call("POST", `/companies/${company.id}/archive`, {
        version: company.version,
      });
      expect(res.statusCode).toBe(204);
    }

    it("gives an Admin every matching archived Company, marked Archived and ranked last", async () => {
      await archive(await createCompany("Initech"));
      await archive(await createCompany("Initech Systems"));
      await createCompany("Initeck Corp");
      await createCompany("Big Initech");
      await archive(await createCompany("Globex"));

      const page = await withArchived("initech");
      expect(shown(page)).toEqual([
        ["Big Initech", null],
        ["Initeck Corp", null],
        ["Initech", "archived"],
        ["Initech Systems", "archived"],
      ]);
      expect(page.total).toBe(4);
      // The tabs count archived records too.
      expect(page.kinds).toContainEqual({ kind: "company", total: 4 });
    });

    it("pages through archived results after the active ones", async () => {
      await archive(await createCompany("Initech"));
      await createCompany("Big Initech");
      await createCompany("Initech Systems");
      const params = new URLSearchParams({
        q: "initech",
        type: "company",
        includeArchived: "true",
        limit: "1",
        offset: "2",
      });
      const res = await call("GET", `/search?${params.toString()}`);
      const page = searchPageSchema.parse(res.json());
      expect(shown(page)).toEqual([["Initech", "archived"]]);
      expect(page.total).toBe(3);
    });

    it("leaves archived records out when includeArchived is false, and always in the dropdown", async () => {
      await archive(await createCompany("Initech"));
      const params = new URLSearchParams({
        q: "initech",
        type: "company",
        includeArchived: "false",
      });
      const res = await call("GET", `/search?${params.toString()}`);
      expect(searchPageSchema.parse(res.json()).total).toBe(0);
      expect((await search("initech")).groups).toEqual([]);
    });

    describe("for a Member", () => {
      const BEN = {
        entraObjectId: "6f1c2c1e-0000-4000-8000-0000000000b1",
        displayName: "Ben Member",
        email: "ben@example.com",
        role: "member",
      } as const;
      let admin: Record<string, string>;
      let ben: Record<string, string>;
      let benId: string;

      beforeEach(async () => {
        admin = cookies;
        ben = await signIn(app, BEN);
        const me = await app.inject({ method: "GET", url: "/api/auth/me", cookies: ben });
        benId = me.json<{ user: { id: string } }>().user.id;
      });

      /** What Ben finds of a kind with archived records included. */
      async function benFinds(q: string, type = "company"): Promise<(string | null)[][]> {
        cookies = ben;
        try {
          return shown(await withArchived(q, type));
        } finally {
          cookies = admin;
        }
      }

      async function setOwners(company: Company, ownerIds: string[]): Promise<Company> {
        const res = await call("PATCH", `/companies/${company.id}`, {
          ownerIds,
          version: company.version,
        });
        expect(res.statusCode).toBe(200);
        return res.json<Company>();
      }

      async function restore(company: Company): Promise<Company> {
        const res = await call("POST", `/companies/${company.id}/restore`, {
          version: company.version + 1,
        });
        expect(res.statusCode).toBe(200);
        return res.json<Company>();
      }

      it("gives a Member the archived Companies they Own, and no others", async () => {
        await archive(await createCompany("Initech Owned", { ownerIds: [benId] }));
        await archive(await createCompany("Initech Other"));
        await createCompany("Initech Active");
        expect(await benFinds("initech")).toEqual([
          ["Initech Active", null],
          ["Initech Owned", "archived"],
        ]);
      });

      it("gives a Member who Owns no Company no archived records", async () => {
        await archive(await createCompany("Initech"));
        expect(await benFinds("initech")).toEqual([]);
      });

      it("follows Ownership as it is now: gained, then lost", async () => {
        const company = await createCompany("Initech");
        await archive(company);
        expect(await benFinds("initech")).toEqual([]);

        const owned = await setOwners(await restore(company), [benId]);
        await archive(owned);
        expect(await benFinds("initech")).toEqual([["Initech", "archived"]]);

        const notOwned = await setOwners(await restore(owned), []);
        await archive(notOwned);
        expect(await benFinds("initech")).toEqual([]);
      });

      it("follows the Ownership of an active Company for a Contact person archived on their own, leaving the search row alone", async () => {
        const company = await createCompany("Initech", { ownerIds: [benId] });
        const peter = await createPerson(company, "Peter", "Gibbons");
        await archivePerson(peter);
        const before = await searchRow(peter.id);
        expect(before).toHaveLength(1);
        expect(await benFinds("gibbons", "contact-person")).toEqual([
          ["Peter Gibbons", "archived"],
        ]);

        await setOwners(company, []);
        expect(await benFinds("gibbons", "contact-person")).toEqual([]);
        // Who Owns the Company is read when searching, never written to the search table.
        expect(await searchRow(peter.id)).toEqual(before);
      });
    });

    it("gives an Admin an archived Contact person and an archived Interaction, marked Archived", async () => {
      const company = await createCompany("Initech");
      const peter = await createPerson(company, "Peter", "Gibbons");
      const me = await app.inject({ method: "GET", url: "/api/auth/me", cookies });
      const adminId = me.json<{ user: { id: string } }>().user.id;
      const logged = await call("POST", `/companies/${company.id}/interactions`, {
        contactPersonIds: [peter.id],
        userIds: [adminId],
        kind: "call",
        direction: "outgoing",
        outcome: "reached",
        happenedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        summary: "Gibbons asked for a quote.",
      });
      expect(logged.statusCode).toBe(201);
      const interaction = logged.json<Interaction>();
      const archivedInteraction = await call("POST", `/interactions/${interaction.id}/archive`, {
        version: interaction.version,
      });
      expect(archivedInteraction.statusCode).toBe(204);
      await archivePerson(peter);

      expect(shown(await withArchived("gibbons", "contact-person"))).toEqual([
        ["Peter Gibbons", "archived"],
      ]);
      expect(shown(await withArchived("gibbons", "interaction"))).toEqual([
        ["Gibbons asked for a quote.", "archived"],
      ]);
    });
  });

  describe("staying current", () => {
    it("finds a renamed Company by its new name only", async () => {
      const company = await createCompany("Initech");
      const res = await call("PATCH", `/companies/${company.id}`, {
        name: "Globex",
        city: "Köln",
        version: company.version,
      });
      expect(res.statusCode).toBe(200);
      expect(await companiesFound("initech")).toEqual([]);
      expect(await companiesFound("globex")).toEqual(["Globex"]);
      expect(await companiesFound("koln")).toEqual(["Globex"]);
    });

    it("never finds an archived Company, and finds it again once restored", async () => {
      const company = await createCompany("Initech");
      const archived = await call("POST", `/companies/${company.id}/archive`, {
        version: company.version,
      });
      expect(archived.statusCode).toBe(204);
      expect(await companiesFound("initech")).toEqual([]);

      const restored = await call("POST", `/companies/${company.id}/restore`, {
        version: company.version + 1,
      });
      expect(restored.statusCode).toBe(200);
      expect(await companiesFound("initech")).toEqual(["Initech"]);
    });
  });

  describe("the query", () => {
    it.each([
      ["shorter than 2 characters", "a"],
      ["shorter than 2 characters once trimmed", "  a  "],
      ["longer than 200 characters", "a".repeat(201)],
    ])("is a validation problem when %s", async (_, q) => {
      const res = await call("GET", `/search?${new URLSearchParams({ q }).toString()}`);
      expect(res.statusCode).toBe(400);
      const problem = problemSchema.parse(res.json());
      if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
      expect(problem.errors.map((e) => e.path)).toEqual(["/q"]);
    });

    it("is a validation problem when missing", async () => {
      const res = await call("GET", "/search");
      expect(res.statusCode).toBe(400);
    });

    it("finds nothing when it has no letters or digits", async () => {
      await createCompany("Initech");
      expect(await search("--")).toEqual({ shortcuts: [], groups: [] });
    });

    it("may be used by every Member", async () => {
      await createCompany("Initech");
      cookies = await signIn(app, ADA);
      expect(await companiesFound("initech")).toEqual(["Initech"]);
    });
  });

  describe("matching Companies", () => {
    it("finds a Company when every query word starts a word of its name", async () => {
      await createCompany("Globex Supplies");
      await createCompany("Definitive");
      expect(await companiesFound("glo sup")).toEqual(["Globex Supplies"]);
      expect(await companiesFound("glo xyz")).toEqual([]);
      expect(await companiesFound("ini")).toEqual([]);
    });

    it("ignores case and accents, and matches ü, ö, ä and ß with ue, oe, ae and ss", async () => {
      await createCompany("Müller GmbH");
      await createCompany("Straße Logistik");
      await createCompany("Ångström Optics");
      await createCompany("Bäcker Söhne");
      for (const q of ["Muller", "Mueller", "Müller", "MÜLLER", "muel"]) {
        expect(await companiesFound(q), q).toEqual(["Müller GmbH"]);
      }
      expect(await companiesFound("Strasse")).toEqual(["Straße Logistik"]);
      expect(await companiesFound("straße")).toEqual(["Straße Logistik"]);
      expect(await companiesFound("angstrom")).toEqual(["Ångström Optics"]);
      expect(await companiesFound("Baecker Soehne")).toEqual(["Bäcker Söhne"]);
    });

    it("finds a Company by its legal name, city, VAT ID or website", async () => {
      await createCompany("Initech", {
        legalName: "Initrode Holding AG",
        city: "Köln",
        vatId: "DE 123 456 789",
        website: "https://www.initech.de/",
      });
      for (const q of ["holding", "koeln", "Köln", "DE1234", "initech.de", "initech de"]) {
        expect(await companiesFound(q), q).toEqual(["Initech"]);
      }
      expect(await companiesFound("https")).toEqual([]);
      expect(await companiesFound("www")).toEqual([]);
    });

    it("finds a name with a typo in a query word of 4 or more letters", async () => {
      await createCompany("Initech");
      await createCompany("Definitive");
      expect(await companiesFound("Initek")).toEqual(["Initech"]);
      expect(await companiesFound("Ini")).toEqual(["Initech"]);
      // "aab" is close to "aaab" (word similarity 0.8), but too short to match by typo.
      await createCompany("Aaab Trading");
      expect(await companiesFound("Aab")).toEqual([]);
    });

    it("never finds the legal name, city, VAT ID or website by typo", async () => {
      await createCompany("Acme", {
        legalName: "Initech Holding",
        city: "Initech City",
        vatId: "INITECH1",
        website: "https://initech.example",
      });
      expect(await companiesFound("Initek")).toEqual([]);
      expect(await companiesFound("Initech")).toEqual(["Acme"]);
    });

    it("requires every query word, whether it matches by prefix or by typo", async () => {
      await createCompany("Initech Berlin");
      expect(await companiesFound("Initek ber")).toEqual(["Initech Berlin"]);
      expect(await companiesFound("Initek ham")).toEqual([]);
    });
  });
  describe("Users", () => {
    /** The titles of the Users a query finds, in the order the dropdown shows them. */
    async function usersFound(q: string): Promise<string[]> {
      const { groups } = await search(q);
      return groups.find((group) => group.kind === "user")?.results.map((r) => r.title) ?? [];
    }

    /** Signs in a User for the first time, which is how a User comes to exist. */
    async function addUser(displayName: string, key: string): Promise<void> {
      await signIn(app, {
        entraObjectId: `6f1c2c1e-0000-4000-8000-00000000${key}`,
        displayName,
        email: `${key}@example.com`,
        role: "member",
      });
    }

    /**
     * Deactivates a User, as losing access does (`apps/api/src/auth/sessions.ts`): only Entra
     * sign-in and its recheck do that, and these tests sign in through the development sign-in.
     */
    async function deactivate(key: string): Promise<void> {
      await db
        .updateTable("users")
        .set({ deactivated_at: new Date() })
        .where("entra_object_id", "=", `6f1c2c1e-0000-4000-8000-00000000${key}`)
        .execute();
    }

    it("finds a User by display name", async () => {
      await addUser("Peter Gibbons", "0001");
      expect(await usersFound("gib")).toEqual(["Peter Gibbons"]);
      expect(await usersFound("peter gibbons")).toEqual(["Peter Gibbons"]);
    });

    it("finds a User by typo, but never by email", async () => {
      await signIn(app, {
        entraObjectId: "6f1c2c1e-0000-4000-8000-000000000001",
        displayName: "Peter Gibbons",
        email: "milton.waddams@example.com",
        role: "member",
      });
      expect(await usersFound("Gibons")).toEqual(["Peter Gibbons"]);
      expect(await usersFound("milton")).toEqual([]);
      expect(await usersFound("example")).toEqual([]);
    });

    it("marks a Deactivated User and ranks them after active ones of the same tier", async () => {
      await addUser("Anna Gibbons", "0001");
      await addUser("Zora Gibbons", "0002");
      await deactivate("0001");
      const { groups } = await search("gibbons");
      expect(groups.find((group) => group.kind === "user")?.results).toEqual([
        expect.objectContaining({ title: "Zora Gibbons", state: null, company: null }),
        expect.objectContaining({ title: "Anna Gibbons", state: "deactivated" }),
      ]);
      // A better tier still comes first.
      expect(await usersFound("anna gibbons")).toEqual(["Anna Gibbons"]);
      await addUser("Gibbons", "0003");
      await deactivate("0003");
      expect(await usersFound("gibbons")).toEqual(["Gibbons", "Zora Gibbons", "Anna Gibbons"]);
    });

    it("reflects a User being Deactivated and becoming active again on sign-in", async () => {
      await addUser("Peter Gibbons", "0001");
      await deactivate("0001");
      expect((await search("gibbons")).groups).toEqual([
        { kind: "user", total: 1, results: [expect.objectContaining({ state: "deactivated" })] },
      ]);
      await addUser("Peter Gibbons", "0001");
      expect((await search("gibbons")).groups).toEqual([
        { kind: "user", total: 1, results: [expect.objectContaining({ state: null })] },
      ]);
    });

    it("finds a User by the display name they signed in with last", async () => {
      await addUser("Peter Gibbons", "0001");
      await addUser("Peter Bolton", "0001");
      expect(await usersFound("gibbons")).toEqual([]);
      expect(await usersFound("bolton")).toEqual(["Peter Bolton"]);
    });
  });
});
