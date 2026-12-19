import {
  searchDropdownSchema,
  type Company,
  type ContactPerson,
  type SearchDropdown,
  type SearchResult,
} from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, resetDatabase, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/** Search finds Contact persons (#97, docs/domain/search.md). */
describe.runIf(url)("Search for Contact persons", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;
  let cookies: Record<string, string>;
  let initech: Company;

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
    initech = await createCompany("Initech");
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

  async function createCompany(name: string): Promise<Company> {
    const res = await call("POST", "/companies", { name });
    expect(res.statusCode).toBe(201);
    return res.json<Company>();
  }

  async function createPerson(
    firstName: string,
    lastName: string,
    body: Record<string, unknown> = {},
    company: Company = initech,
  ): Promise<ContactPerson> {
    const res = await call("POST", `/companies/${company.id}/contact-persons`, {
      firstName,
      lastName,
      ...body,
    });
    expect(res.statusCode).toBe(201);
    return res.json<ContactPerson>();
  }

  async function search(q: string): Promise<SearchDropdown> {
    const res = await call("GET", `/search?${new URLSearchParams({ q }).toString()}`);
    expect(res.statusCode).toBe(200);
    return searchDropdownSchema.parse(res.json());
  }

  async function personResults(q: string): Promise<SearchResult[]> {
    const { groups } = await search(q);
    return groups.find((group) => group.kind === "contact-person")?.results ?? [];
  }

  /** The titles of the Contact persons a query finds, in the order the dropdown shows them. */
  async function peopleFound(q: string): Promise<string[]> {
    return (await personResults(q)).map((r) => r.title);
  }

  it("finds a Contact person by name, as a group after Companies, with their Company", async () => {
    await createCompany("Peter's Pies");
    const peter = await createPerson("Peter", "Gibbons");
    const { groups } = await search("peter");
    expect(groups.map((group) => group.kind)).toEqual(["company", "contact-person"]);
    expect(groups[1]).toEqual({
      kind: "contact-person",
      total: 1,
      results: [
        {
          kind: "contact-person",
          id: peter.id,
          title: "Peter Gibbons",
          company: { id: initech.id, name: "Initech" },
          state: null,
        },
      ],
    });
  });

  describe("matching", () => {
    it("finds a Contact person by first and last name in either order, and by typo", async () => {
      await createPerson("Peter", "Gibbons");
      await createPerson("Samir", "Nagheenanajar");
      for (const q of ["Peter Gibbons", "Gibbons Peter", "gib pet", "Gibons", "Gibons Peter"]) {
        expect(await peopleFound(q), q).toEqual(["Peter Gibbons"]);
      }
    });

    it("finds a Contact person by email, job title and phone, by prefix only", async () => {
      await createPerson("Peter", "Gibbons", {
        email: "p.gibbons@initech.de",
        jobTitle: "Software Engineer",
        phone: "+49 (30) 12-34",
      });
      for (const q of ["p.gibbons@initech.de", "p.gib", "initech.de", "soft eng", "engineer"]) {
        expect(await peopleFound(q), q).toEqual(["Peter Gibbons"]);
      }
      expect(await peopleFound("ineer")).toEqual([]);
      expect(await peopleFound("Enginer")).toEqual([]);
    });

    it("finds a Contact person by the digits of their phone, whatever separates them", async () => {
      await createPerson("Peter", "Gibbons", { phone: "+49 (30) 12-34" });
      await createPerson("Michael", "Bolton", { phone: "030 5555" });
      for (const q of ["+49 30 1234", "4930", "+49-30-12", "(49) 301", "49301234"]) {
        expect(await peopleFound(q), q).toEqual(["Peter Gibbons"]);
      }
      expect(await peopleFound("030 55")).toEqual(["Michael Bolton"]);
      expect(await peopleFound("30 1234")).toEqual([]);
      expect(await peopleFound("+49 30 1235")).toEqual([]);
      // Digits typed among words are words, not a phone number.
      expect(await peopleFound("Peter 4930")).toEqual(["Peter Gibbons"]);
      expect(await peopleFound("Peter 30")).toEqual([]);
    });

    it("does not find a Contact person by their Company's name", async () => {
      await createPerson("Peter", "Gibbons");
      expect(await peopleFound("initech")).toEqual([]);
    });

    it("finds Contact persons across every Company", async () => {
      const globex = await createCompany("Globex");
      await createPerson("Peter", "Gibbons");
      await createPerson("Peter", "Globex", {}, globex);
      expect(await personResults("peter")).toEqual([
        expect.objectContaining({
          title: "Peter Gibbons",
          company: { id: initech.id, name: "Initech" },
        }),
        expect.objectContaining({
          title: "Peter Globex",
          company: { id: globex.id, name: "Globex" },
        }),
      ]);
    });
  });

  describe("ranking", () => {
    it("puts the exact name first, then a name match, then another field, then a typo", async () => {
      await createPerson("Gibbonz", "Smith");
      await createPerson("Anne", "Smith", { email: "gibbons@initech.de" });
      await createPerson("Peter", "Gibbons");
      expect(await peopleFound("gibbons")).toEqual([
        "Peter Gibbons",
        "Anne Smith",
        "Gibbonz Smith",
      ]);

      // A Contact person's name is first + last name and last + first name (#64), so both of
      // these are the query exactly, and come by name.
      await createPerson("Gibbons", "Peter");
      expect(await peopleFound("peter gibbons")).toEqual(["Gibbons Peter", "Peter Gibbons"]);
      expect(await peopleFound("gibbons peter")).toEqual(["Gibbons Peter", "Peter Gibbons"]);
      // Both names start with "gibbons", one way round or the other.
      expect(await peopleFound("gibbons")).toEqual([
        "Gibbons Peter",
        "Peter Gibbons",
        "Anne Smith",
      ]);
    });

    it("ranks last name, then first name, as the exact name", async () => {
      // "Gibbons Peterson" only starts with the query, so it comes after, though it sorts first.
      await createPerson("Gibbons", "Peterson");
      await createPerson("Peter", "Gibbons");
      expect(await peopleFound("gibbons peter")).toEqual(["Peter Gibbons", "Gibbons Peterson"]);
    });
  });

  describe("staying current", () => {
    it("finds an edited Contact person by their new details only", async () => {
      const peter = await createPerson("Peter", "Gibbons", { phone: "030 1234" });
      const res = await call("PATCH", `/contact-persons/${peter.id}`, {
        lastName: "Bolton",
        jobTitle: "Engineer",
        phone: "040 9876",
        version: peter.version,
      });
      expect(res.statusCode).toBe(200);
      expect(await peopleFound("gibbons")).toEqual([]);
      expect(await peopleFound("030 1")).toEqual([]);
      expect(await peopleFound("bolton")).toEqual(["Peter Bolton"]);
      expect(await peopleFound("engineer")).toEqual(["Peter Bolton"]);
      expect(await peopleFound("040 98")).toEqual(["Peter Bolton"]);
    });

    it("shows a moved Contact person with their new Company, and a renamed Company's new name", async () => {
      const peter = await createPerson("Peter", "Gibbons");
      const globex = await createCompany("Globex");
      const moved = await call("PATCH", `/contact-persons/${peter.id}`, {
        companyId: globex.id,
        version: peter.version,
      });
      expect(moved.statusCode).toBe(200);
      const renamed = await call("PATCH", `/companies/${globex.id}`, {
        name: "Globex Corp",
        version: globex.version,
      });
      expect(renamed.statusCode).toBe(200);
      expect(await personResults("peter")).toEqual([
        expect.objectContaining({ company: { id: globex.id, name: "Globex Corp" } }),
      ]);
    });

    it("never finds an archived Contact person, and finds them again once restored", async () => {
      const peter = await createPerson("Peter", "Gibbons", { phone: "+49 (30) 12-34" });
      const archived = await call("POST", `/contact-persons/${peter.id}/archive`, {
        version: peter.version,
      });
      expect(archived.statusCode).toBe(204);
      expect(await peopleFound("peter")).toEqual([]);
      expect(await peopleFound("+49 30 1234")).toEqual([]);

      const restored = await call("POST", `/contact-persons/${peter.id}/restore`, {
        version: peter.version + 1,
      });
      expect(restored.statusCode).toBe(200);
      expect(await peopleFound("peter")).toEqual(["Peter Gibbons"]);
    });

    it("never finds a Contact person archived with their Company, until it is restored", async () => {
      await createPerson("Peter", "Gibbons");
      const archived = await call("POST", `/companies/${initech.id}/archive`, {
        version: initech.version,
      });
      expect(archived.statusCode).toBe(204);
      expect(await peopleFound("peter")).toEqual([]);

      const restored = await call("POST", `/companies/${initech.id}/restore`, {
        version: initech.version + 1,
      });
      expect(restored.statusCode).toBe(200);
      expect(await peopleFound("peter")).toEqual(["Peter Gibbons"]);
    });
  });
});
