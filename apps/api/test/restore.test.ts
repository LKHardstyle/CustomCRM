import {
  archivedCompanyPageSchema,
  archivedContactPersonPageSchema,
  historyPageSchema,
  isProblem,
  problemSchema,
  type Company,
  type ContactPerson,
  type HistoryPage,
} from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, resetDatabase, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();
const MISSING_ID = "00000000-0000-4000-8000-000000000000";

describe.runIf(url)("Archived records and restoring them", () => {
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

  async function createCompany(body: object = {}): Promise<Company> {
    const res = await call("POST", "/companies", { name: "Acme GmbH", ...body });
    expect(res.statusCode).toBe(201);
    return res.json<Company>();
  }

  async function createContactPerson(companyId: string, body: object): Promise<ContactPerson> {
    const res = await call("POST", `/companies/${companyId}/contact-persons`, body);
    expect(res.statusCode).toBe(201);
    return res.json<ContactPerson>();
  }

  async function archive(path: string, version: number): Promise<void> {
    expect((await call("POST", `${path}/archive`, { version })).statusCode).toBe(204);
  }

  async function history(path: string): Promise<HistoryPage> {
    const res = await call("GET", `${path}/history`);
    expect(res.statusCode).toBe(200);
    return historyPageSchema.parse(res.json());
  }

  describe("the Archived list of Companies", () => {
    it("lists only archived Companies, searchable, with who would come back with them", async () => {
      const acme = await createCompany();
      await createContactPerson(acme.id, { firstName: "Ada", lastName: "Lovelace" });
      const alan = await createContactPerson(acme.id, { firstName: "Alan", lastName: "Turing" });
      await archive(`/contact-persons/${alan.id}`, 1);
      await archive(`/companies/${acme.id}`, 1);
      const globex = await createCompany({ name: "Globex", city: "Springfield" });
      await archive(`/companies/${globex.id}`, 1);
      await createCompany({ name: "Initech" });

      const res = await call("GET", "/archived/companies");
      expect(res.statusCode).toBe(200);
      const page = archivedCompanyPageSchema.parse(res.json());
      expect(page.total).toBe(2);
      // Most recently archived first.
      expect(page.items.map((c) => [c.name, c.contactPersonsAlongWith, c.version])).toEqual([
        ["Globex", 0, 2],
        ["Acme GmbH", 1, 2],
      ]);

      const found = archivedCompanyPageSchema.parse(
        (await call("GET", "/archived/companies?search=spring")).json(),
      );
      expect(found.items.map((c) => c.name)).toEqual(["Globex"]);
    });
  });

  describe("restoring a Company", () => {
    it("brings back the Contact persons archived along with it, not those archived on their own", async () => {
      const acme = await createCompany();
      const ada = await createContactPerson(acme.id, { firstName: "Ada", lastName: "Lovelace" });
      const grace = await createContactPerson(acme.id, {
        firstName: "Grace",
        lastName: "Hopper",
      });
      // Left before the Company was archived, so she stays archived.
      const alan = await createContactPerson(acme.id, { firstName: "Alan", lastName: "Turing" });
      await archive(`/contact-persons/${alan.id}`, 1);
      await archive(`/companies/${acme.id}`, 1);

      const res = await call("POST", `/companies/${acme.id}/restore`, { version: 2 });
      expect(res.statusCode).toBe(200);
      expect(res.json<Company>()).toMatchObject({
        id: acme.id,
        name: "Acme GmbH",
        contactPersonCount: 2,
        version: 3,
      });

      expect((await call("GET", `/companies/${acme.id}`)).statusCode).toBe(200);
      const active = (await call("GET", `/companies/${acme.id}/contact-persons`)).json<{
        items: ContactPerson[];
      }>();
      expect(active.items.map((cp) => cp.firstName)).toEqual(["Grace", "Ada"]);
      expect((await call("GET", `/contact-persons/${alan.id}`)).statusCode).toBe(404);
      expect((await call("GET", "/archived/companies")).json()).toMatchObject({ total: 0 });

      // The Company's entry lists who came back with it; theirs point to it.
      const [entry] = (await history(`/companies/${acme.id}`)).items;
      expect(entry).toMatchObject({ kind: "restored", changes: [], alongWithCompany: null });
      expect(entry?.contactPersons).toEqual([
        { id: grace.id, firstName: "Grace", lastName: "Hopper" },
        { id: ada.id, firstName: "Ada", lastName: "Lovelace" },
      ]);
      const [adaEntry] = (await history(`/contact-persons/${ada.id}`)).items;
      expect(adaEntry).toMatchObject({
        kind: "restored",
        changes: [],
        author: { displayName: "Ada Lovelace" },
        alongWithCompany: { companyId: acme.id, entryId: entry?.id },
      });
      expect((await history(`/contact-persons/${alan.id}`)).items[0]?.kind).toBe("archived");
    });
  });

  describe("restoring a Contact person", () => {
    it("brings them back into their own Company when it is active, as one entry", async () => {
      const acme = await createCompany();
      const ada = await createContactPerson(acme.id, { firstName: "Ada", lastName: "Lovelace" });
      await archive(`/contact-persons/${ada.id}`, 1);

      // Matched like Search (#106): by her own name, not her Company's.
      const listed = archivedContactPersonPageSchema.parse(
        (await call("GET", "/archived/contact-persons?search=lovelace")).json(),
      );
      expect(listed.items).toEqual([
        expect.objectContaining({
          id: ada.id,
          firstName: "Ada",
          archivedAlongWithCompany: false,
          company: { id: acme.id, name: "Acme GmbH", archived: false },
          version: 2,
        }),
      ]);

      const res = await call("POST", `/contact-persons/${ada.id}/restore`, { version: 2 });
      expect(res.statusCode).toBe(200);
      expect(res.json<ContactPerson>()).toMatchObject({ companyId: acme.id, version: 3 });
      expect((await call("GET", `/contact-persons/${ada.id}`)).statusCode).toBe(200);

      const page = await history(`/contact-persons/${ada.id}`);
      expect(page.items.map((entry) => [entry.kind, entry.changes])).toEqual([
        ["restored", []],
        ["archived", []],
        ["created", expect.any(Array)],
      ]);
    });
  });

  describe("restoring a Contact person whose Company is archived", () => {
    async function adaAtArchivedGlobex(): Promise<{ ada: ContactPerson; globex: Company }> {
      const globex = await createCompany({ name: "Globex" });
      const ada = await createContactPerson(globex.id, { firstName: "Ada", lastName: "Lovelace" });
      await archive(`/companies/${globex.id}`, 1);
      return { ada, globex };
    }

    it("brings them back into an active Company the Admin chooses, as one entry", async () => {
      const { ada, globex } = await adaAtArchivedGlobex();
      const initech = await createCompany({ name: "Initech" });

      const listed = archivedContactPersonPageSchema.parse(
        (await call("GET", "/archived/contact-persons")).json(),
      );
      expect(listed.items[0]).toMatchObject({
        archivedAlongWithCompany: true,
        company: { id: globex.id, name: "Globex", archived: true },
      });

      const res = await call("POST", `/contact-persons/${ada.id}/restore`, {
        version: 2,
        companyId: initech.id,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json<ContactPerson>()).toMatchObject({ companyId: initech.id });

      // "Restored, into Initech (was Globex)": not a restore plus a move.
      const page = await history(`/contact-persons/${ada.id}`);
      expect(page.items[0]).toMatchObject({
        kind: "restored",
        changes: [{ field: "companyId", old: globex.id, new: initech.id }],
        alongWithCompany: null,
      });
      expect(page.items.map((entry) => entry.kind)).toEqual(["restored", "archived", "created"]);
      expect(page.companyNames).toMatchObject({ [globex.id]: "Globex", [initech.id]: "Initech" });

      // Restoring Globex later doesn't bring her back a second time.
      const restored = await call("POST", `/companies/${globex.id}/restore`, { version: 2 });
      expect(restored.json<Company>()).toMatchObject({ contactPersonCount: 0 });
    });

    it("refuses without a chosen Company, saying which field is missing", async () => {
      const { ada } = await adaAtArchivedGlobex();
      const res = await call("POST", `/contact-persons/${ada.id}/restore`, { version: 2 });
      expect(res.statusCode).toBe(400);
      const problem = problemSchema.parse(res.json());
      expect(isProblem(problem, "invalid-request") && problem.errors[0]?.path).toBe("/companyId");
      expect((await call("GET", `/contact-persons/${ada.id}`)).statusCode).toBe(404);
    });

    it("refuses when someone at the chosen Company uses their email address", async () => {
      const globex = await createCompany({ name: "Globex" });
      const ada = await createContactPerson(globex.id, {
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
      });
      await archive(`/companies/${globex.id}`, 1);
      const initech = await createCompany({ name: "Initech" });
      const byron = await createContactPerson(initech.id, {
        firstName: "Ada",
        lastName: "Byron",
        email: "ada@example.com",
      });

      const res = await call("POST", `/contact-persons/${ada.id}/restore`, {
        version: 2,
        companyId: initech.id,
      });
      expect(res.statusCode).toBe(409);
      expect(problemSchema.parse(res.json())).toMatchObject({
        clash: { record: "contact-person", id: byron.id, name: "Ada Byron" },
      });
      expect((await call("GET", `/contact-persons/${ada.id}`)).statusCode).toBe(404);
      expect((await history(`/contact-persons/${ada.id}`)).items[0]?.kind).toBe("archived");
    });

    it("refuses a chosen Company that is archived too", async () => {
      const { ada, globex } = await adaAtArchivedGlobex();
      const res = await call("POST", `/contact-persons/${ada.id}/restore`, {
        version: 2,
        companyId: globex.id,
      });
      expect(res.statusCode).toBe(404);
    });

    it("refuses a chosen Company when their own is active", async () => {
      const acme = await createCompany();
      const initech = await createCompany({ name: "Initech" });
      const ada = await createContactPerson(acme.id, { firstName: "Ada", lastName: "Lovelace" });
      await archive(`/contact-persons/${ada.id}`, 1);

      const res = await call("POST", `/contact-persons/${ada.id}/restore`, {
        version: 2,
        companyId: initech.id,
      });
      expect(res.statusCode).toBe(400);
      expect((await call("GET", `/contact-persons/${ada.id}`)).statusCode).toBe(404);
    });
  });

  describe("refuses a restore that clashes with an active record, restoring nothing", () => {
    it("when an active Company has the name", async () => {
      const acme = await createCompany();
      await createContactPerson(acme.id, { firstName: "Ada", lastName: "Lovelace" });
      await archive(`/companies/${acme.id}`, 1);
      const newAcme = await createCompany({ name: "ACME GmbH" });

      const res = await call("POST", `/companies/${acme.id}/restore`, { version: 2 });
      expect(res.statusCode).toBe(409);
      const problem = problemSchema.parse(res.json());
      expect(isProblem(problem, "restore-clash")).toBe(true);
      expect(problem).toMatchObject({
        clash: { record: "company", id: newAcme.id, name: "ACME GmbH" },
      });
      expect(problem.detail).toContain("ACME GmbH");

      const archived = archivedCompanyPageSchema.parse(
        (await call("GET", "/archived/companies")).json(),
      );
      expect(archived.items.map((c) => [c.name, c.contactPersonsAlongWith])).toEqual([
        ["Acme GmbH", 1],
      ]);
      expect((await history(`/companies/${acme.id}`)).items[0]?.kind).toBe("archived");
    });

    it("when a Contact person archived along with the Company has an email in active use", async () => {
      const acme = await createCompany();
      await createContactPerson(acme.id, {
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
      });
      await archive(`/companies/${acme.id}`, 1);
      const initech = await createCompany({ name: "Initech" });
      const byron = await createContactPerson(initech.id, {
        firstName: "Ada",
        lastName: "Byron",
        email: "ada@example.com",
      });

      const res = await call("POST", `/companies/${acme.id}/restore`, { version: 2 });
      expect(res.statusCode).toBe(409);
      const problem = problemSchema.parse(res.json());
      expect(problem).toMatchObject({
        clash: { record: "contact-person", id: byron.id, name: "Ada Byron" },
      });
      expect(problem.detail).toContain("ada@example.com");
      expect(problem.detail).toContain("Initech");

      // All or nothing: the Company is not restored without her.
      expect((await call("GET", `/companies/${acme.id}`)).statusCode).toBe(404);
      expect((await history(`/companies/${acme.id}`)).items[0]?.kind).toBe("archived");
    });
  });

  describe("refuses a restore of a record", () => {
    it("someone else changed since it was loaded, with 409", async () => {
      const acme = await createCompany();
      const ada = await createContactPerson(acme.id, { firstName: "Ada", lastName: "Lovelace" });
      await archive(`/contact-persons/${ada.id}`, 1);
      await archive(`/companies/${acme.id}`, 1);

      for (const path of [`/companies/${acme.id}`, `/contact-persons/${ada.id}`]) {
        const res = await call("POST", `${path}/restore`, { version: 1 });
        expect(res.statusCode).toBe(409);
        expect(isProblem(problemSchema.parse(res.json()), "stale-version")).toBe(true);
      }
      expect((await call("GET", `/companies/${acme.id}`)).statusCode).toBe(404);
    });

    it("that is active, or doesn't exist, with 404", async () => {
      const acme = await createCompany();
      const ada = await createContactPerson(acme.id, { firstName: "Ada", lastName: "Lovelace" });
      expect((await call("POST", `/companies/${acme.id}/restore`, { version: 1 })).statusCode).toBe(
        404,
      );
      expect(
        (await call("POST", `/contact-persons/${ada.id}/restore`, { version: 1 })).statusCode,
      ).toBe(404);
      expect(
        (await call("POST", `/companies/${MISSING_ID}/restore`, { version: 1 })).statusCode,
      ).toBe(404);
    });
  });

  it("refuses to restore a Contact person whose email address an active one uses", async () => {
    const acme = await createCompany();
    const ada = await createContactPerson(acme.id, {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
    });
    await archive(`/contact-persons/${ada.id}`, 1);
    const byron = await createContactPerson(acme.id, {
      firstName: "Ada",
      lastName: "Byron",
      email: "ada@example.com",
    });

    const res = await call("POST", `/contact-persons/${ada.id}/restore`, { version: 2 });
    expect(res.statusCode).toBe(409);
    const problem = problemSchema.parse(res.json());
    expect(problem).toMatchObject({
      clash: { record: "contact-person", id: byron.id, name: "Ada Byron" },
    });
    expect(problem.detail).toContain("ada@example.com");
    expect((await call("GET", `/contact-persons/${ada.id}`)).statusCode).toBe(404);
    expect((await history(`/contact-persons/${ada.id}`)).items[0]?.kind).toBe("archived");
  });

  describe("notes on archiving and restoring", () => {
    it("show on a Company's archive entry, and on the entries of those archived along with it", async () => {
      const acme = await createCompany();
      const ada = await createContactPerson(acme.id, { firstName: "Ada", lastName: "Lovelace" });

      const res = await call("POST", `/companies/${acme.id}/archive`, {
        version: 1,
        note: "  Closed down in November.  ",
      });
      expect(res.statusCode).toBe(204);

      const [entry] = (await history(`/companies/${acme.id}`)).items;
      expect(entry).toMatchObject({ kind: "archived", note: "Closed down in November." });
      const [adaEntry] = (await history(`/contact-persons/${ada.id}`)).items;
      expect(adaEntry).toMatchObject({
        kind: "archived",
        alongWithCompany: { companyId: acme.id, entryId: entry?.id },
        note: "Closed down in November.",
      });
    });

    it("show on restore entries, the Company's on those restored along with it", async () => {
      const globex = await createCompany({ name: "Globex" });
      const ada = await createContactPerson(globex.id, { firstName: "Ada", lastName: "Lovelace" });
      const alan = await createContactPerson(globex.id, { firstName: "Alan", lastName: "Turing" });
      await archive(`/companies/${globex.id}`, 1);
      const initech = await createCompany({ name: "Initech" });

      const moved = await call("POST", `/contact-persons/${alan.id}/restore`, {
        version: 2,
        companyId: initech.id,
        note: "Joined Initech.",
      });
      expect(moved.statusCode).toBe(200);
      expect((await history(`/contact-persons/${alan.id}`)).items[0]).toMatchObject({
        kind: "restored",
        changes: [{ field: "companyId", old: globex.id, new: initech.id }],
        note: "Joined Initech.",
      });

      const restored = await call("POST", `/companies/${globex.id}/restore`, {
        version: 2,
        note: "Doing business again.",
      });
      expect(restored.statusCode).toBe(200);
      const [entry] = (await history(`/companies/${globex.id}`)).items;
      expect(entry).toMatchObject({ kind: "restored", note: "Doing business again." });
      expect((await history(`/contact-persons/${ada.id}`)).items[0]).toMatchObject({
        kind: "restored",
        alongWithCompany: { companyId: globex.id, entryId: entry?.id },
        note: "Doing business again.",
      });
    });

    it("are left out when blank, as when none is given", async () => {
      const acme = await createCompany();
      await archive(`/companies/${acme.id}`, 1);
      const res = await call("POST", `/companies/${acme.id}/restore`, { version: 2, note: " \n " });
      expect(res.statusCode).toBe(200);
      const page = await history(`/companies/${acme.id}`);
      expect(page.items.map((item) => [item.kind, item.note])).toEqual([
        ["restored", null],
        ["archived", null],
        ["created", null],
      ]);
    });

    it("are at most 500 characters: a longer one is refused and nothing is archived", async () => {
      const acme = await createCompany();
      const ada = await createContactPerson(acme.id, { firstName: "Ada", lastName: "Lovelace" });

      const tooLong = await call("POST", `/contact-persons/${ada.id}/archive`, {
        version: 1,
        note: "x".repeat(501),
      });
      expect(tooLong.statusCode).toBe(400);
      const problem = problemSchema.parse(tooLong.json());
      expect(isProblem(problem, "invalid-request") && problem.errors[0]?.path).toBe("/note");
      expect((await call("GET", `/contact-persons/${ada.id}`)).statusCode).toBe(200);
      expect((await history(`/contact-persons/${ada.id}`)).items[0]?.kind).toBe("created");

      const longest = "x".repeat(500);
      await call("POST", `/contact-persons/${ada.id}/archive`, { version: 1, note: longest });
      expect((await history(`/contact-persons/${ada.id}`)).items[0]).toMatchObject({
        kind: "archived",
        note: longest,
      });
    });
  });

  describe("is for Admins, and Owners of their Companies", () => {
    it("shows a Member who owns none of them nothing, and refuses restoring, with 403", async () => {
      const acme = await createCompany();
      const ada = await createContactPerson(acme.id, { firstName: "Ada", lastName: "Lovelace" });
      await archive(`/contact-persons/${ada.id}`, 1);
      const globex = await createCompany({ name: "Globex" });
      await archive(`/companies/${globex.id}`, 1);

      cookies = await signIn(app, { ...ADA, role: "member" });
      for (const path of ["/archived/companies", "/archived/contact-persons"]) {
        const res = await call("GET", path);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ items: [], total: 0 });
      }
      const refused = [
        await call("POST", `/companies/${globex.id}/restore`, { version: 2 }),
        await call("POST", `/contact-persons/${ada.id}/restore`, { version: 2 }),
      ];
      for (const res of refused) {
        expect(res.statusCode).toBe(403);
        expect(isProblem(problemSchema.parse(res.json()), "role-required")).toBe(true);
      }
      expect((await call("GET", `/contact-persons/${ada.id}`)).statusCode).toBe(404);
      expect((await call("GET", `/companies/${globex.id}`)).statusCode).toBe(404);
    });
  });
});
