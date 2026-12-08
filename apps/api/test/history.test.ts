import {
  historyPageSchema,
  type Company,
  type ContactPerson,
  type HistoryPage,
} from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, resetDatabase, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();
const MISSING_ID = "00000000-0000-4000-8000-000000000000";

describe.runIf(url)("History", () => {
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

  async function history(path: string): Promise<HistoryPage> {
    const res = await call("GET", `${path}/history`);
    expect(res.statusCode).toBe(200);
    return historyPageSchema.parse(res.json());
  }

  describe("of a Company", () => {
    it("starts with its creation, by whom, with every field it was created with", async () => {
      const company = await createCompany({ city: "Berlin" });

      const page = await history(`/companies/${company.id}`);
      expect(page.total).toBe(1);
      expect(page.items[0]?.author).toMatchObject({
        displayName: "Ada Lovelace",
        deactivated: false,
      });
      expect(page.items).toEqual([
        expect.objectContaining({
          kind: "created",
          changes: [
            { field: "name", old: null, new: "Acme GmbH" },
            { field: "city", old: null, new: "Berlin" },
          ],
          alongWithCompany: null,
          contactPersons: [],
        }),
      ]);
    });

    it("records an edit with the old and new value of each changed field, newest first", async () => {
      const company = await createCompany({ city: "Berlin", vatId: "DE123456789" });
      const res = await call("PATCH", `/companies/${company.id}`, {
        city: "Hamburg",
        vatId: "",
        name: "Acme GmbH",
        version: 1,
      });
      expect(res.statusCode).toBe(200);

      const page = await history(`/companies/${company.id}`);
      expect(page.items.map((entry) => entry.kind)).toEqual(["edited", "created"]);
      // The name was sent but not changed, so it is not listed.
      expect(page.items[0]?.changes).toEqual([
        { field: "vatId", old: "DE123456789", new: null },
        { field: "city", old: "Berlin", new: "Hamburg" },
      ]);
    });

    it("records nothing for a change that fails", async () => {
      const company = await createCompany();
      await createCompany({ name: "Initech" });
      const stale = await call("PATCH", `/companies/${company.id}`, { city: "Köln", version: 7 });
      expect(stale.statusCode).toBe(409);
      const taken = await call("PATCH", `/companies/${company.id}`, {
        name: "initech",
        version: 1,
      });
      expect(taken.statusCode).toBe(409);

      const page = await history(`/companies/${company.id}`);
      expect(page.items.map((entry) => entry.kind)).toEqual(["created"]);
    });

    it("records an archive, listing the Contact persons archived along with it", async () => {
      const company = await createCompany();
      const ada = await createContactPerson(company.id, { firstName: "Ada", lastName: "Lovelace" });
      const grace = await createContactPerson(company.id, {
        firstName: "Grace",
        lastName: "Hopper",
      });
      // Archived on her own before the Company, so not along with it.
      const alan = await createContactPerson(company.id, { firstName: "Alan", lastName: "Turing" });
      await call("POST", `/contact-persons/${alan.id}/archive`, { version: 1 });

      const archived = await call("POST", `/companies/${company.id}/archive`, { version: 1 });
      expect(archived.statusCode).toBe(204);

      const page = await history(`/companies/${company.id}`);
      const [entry] = page.items;
      expect(entry).toMatchObject({ kind: "archived", changes: [] });
      expect(entry?.contactPersons).toEqual([
        { id: grace.id, firstName: "Grace", lastName: "Hopper" },
        { id: ada.id, firstName: "Ada", lastName: "Lovelace" },
      ]);
      // Only the Company's own changes: not the creation or archive of its Contact persons.
      expect(page.items.map((item) => item.kind)).toEqual(["archived", "created"]);

      const adaHistory = await history(`/contact-persons/${ada.id}`);
      expect(adaHistory.items[0]).toMatchObject({
        kind: "archived",
        author: { displayName: "Ada Lovelace" },
        alongWithCompany: { companyId: company.id, entryId: entry?.id },
      });
      expect(adaHistory.companyNames).toEqual({ [company.id]: "Acme GmbH" });

      const alanHistory = await history(`/contact-persons/${alan.id}`);
      expect(alanHistory.items.map((item) => [item.kind, item.alongWithCompany])).toEqual([
        ["archived", null],
        ["created", null],
      ]);
    });
  });

  describe("of a Contact person", () => {
    it("records their creation at their Company, with every field", async () => {
      const company = await createCompany();
      const ada = await createContactPerson(company.id, {
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
      });

      const page = await history(`/contact-persons/${ada.id}`);
      expect(page.items).toEqual([
        expect.objectContaining({
          kind: "created",
          changes: [
            { field: "companyId", old: null, new: company.id },
            { field: "firstName", old: null, new: "Ada" },
            { field: "lastName", old: null, new: "Lovelace" },
            { field: "email", old: null, new: "ada@example.com" },
          ],
        }),
      ]);
      expect(page.companyNames).toEqual({ [company.id]: "Acme GmbH" });
    });

    it("records an edit with old and new values", async () => {
      const company = await createCompany();
      const ada = await createContactPerson(company.id, { firstName: "Ada", lastName: "Byron" });
      await call("PATCH", `/contact-persons/${ada.id}`, {
        lastName: "Lovelace",
        phone: "+49 30 1234",
        version: 1,
      });

      const [entry] = (await history(`/contact-persons/${ada.id}`)).items;
      expect(entry).toMatchObject({
        kind: "edited",
        changes: [
          { field: "lastName", old: "Byron", new: "Lovelace" },
          { field: "phone", old: null, new: "+49 30 1234" },
        ],
      });
    });

    it("records a move to another Company, with what else changed, as one entry", async () => {
      const globex = await createCompany({ name: "Globex" });
      const initech = await createCompany({ name: "Initech" });
      const ada = await createContactPerson(globex.id, { firstName: "Ada", lastName: "Lovelace" });
      const moved = await call("PATCH", `/contact-persons/${ada.id}`, {
        companyId: initech.id,
        jobTitle: "CTO",
        version: 1,
      });
      expect(moved.statusCode).toBe(200);

      const page = await history(`/contact-persons/${ada.id}`);
      expect(page.items.map((entry) => entry.kind)).toEqual(["moved", "created"]);
      expect(page.items[0]?.changes).toEqual([
        { field: "companyId", old: globex.id, new: initech.id },
        { field: "jobTitle", old: null, new: "CTO" },
      ]);
      expect(page.companyNames).toEqual({ [globex.id]: "Globex", [initech.id]: "Initech" });

      // A move is the Contact person's change, not either Company's.
      expect((await history(`/companies/${initech.id}`)).items.map((e) => e.kind)).toEqual([
        "created",
      ]);
    });

    it("records nothing for a move that fails", async () => {
      const company = await createCompany();
      const gone = await createCompany({ name: "Gone Corp" });
      await call("POST", `/companies/${gone.id}/archive`, { version: 1 });
      const ada = await createContactPerson(company.id, { firstName: "Ada", lastName: "Lovelace" });

      const res = await call("PATCH", `/contact-persons/${ada.id}`, {
        companyId: gone.id,
        version: 1,
      });
      expect(res.statusCode).toBe(404);
      const stale = await call("PATCH", `/contact-persons/${ada.id}`, {
        jobTitle: "CTO",
        version: 2,
      });
      expect(stale.statusCode).toBe(409);

      const page = await history(`/contact-persons/${ada.id}`);
      expect(page.items.map((entry) => entry.kind)).toEqual(["created"]);
    });
  });

  describe("reading", () => {
    it("says when History started, no later than its first entry", async () => {
      const company = await createCompany();
      const page = await history(`/companies/${company.id}`);
      const [created] = page.items;
      expect(new Date(page.startsAt).getTime()).toBeLessThanOrEqual(
        new Date(created?.at ?? "").getTime(),
      );
    });

    it("is open to Members for active records, and archived ones stay with Admins", async () => {
      const company = await createCompany();
      const ada = await createContactPerson(company.id, { firstName: "Ada", lastName: "Lovelace" });
      const archived = await createCompany({ name: "Gone Corp" });
      const grace = await createContactPerson(archived.id, {
        firstName: "Grace",
        lastName: "Hopper",
      });
      await call("POST", `/companies/${archived.id}/archive`, { version: 1 });

      // An Admin reads an archived record's History, to see who archived it.
      expect((await call("GET", `/companies/${archived.id}/history`)).statusCode).toBe(200);
      expect((await call("GET", `/contact-persons/${grace.id}/history`)).statusCode).toBe(200);

      cookies = await signIn(app, { ...ADA, role: "member" });
      expect((await call("GET", `/companies/${company.id}/history`)).statusCode).toBe(200);
      expect((await call("GET", `/contact-persons/${ada.id}/history`)).statusCode).toBe(200);
      expect((await call("GET", `/companies/${archived.id}/history`)).statusCode).toBe(404);
      expect((await call("GET", `/contact-persons/${grace.id}/history`)).statusCode).toBe(404);
    });

    it("answers 404 for a record that doesn't exist", async () => {
      expect((await call("GET", `/companies/${MISSING_ID}/history`)).statusCode).toBe(404);
      expect((await call("GET", `/contact-persons/${MISSING_ID}/history`)).statusCode).toBe(404);
    });

    it("pages through a long History, newest first", async () => {
      const company = await createCompany();
      for (const [version, city] of ["Berlin", "Hamburg", "Köln"].entries()) {
        await call("PATCH", `/companies/${company.id}`, { city, version: version + 1 });
      }
      const res = await call("GET", `/companies/${company.id}/history?limit=2&offset=1`);
      const page = historyPageSchema.parse(res.json());
      expect(page.total).toBe(4);
      expect(page.items.map((entry) => entry.changes[0]?.new)).toEqual(["Hamburg", "Berlin"]);
    });

    it("keeps the name of an author who has since been Deactivated, marked as such", async () => {
      const grace = {
        ...ADA,
        entraObjectId: "grace",
        displayName: "Grace Hopper",
        email: "g@x.de",
      };
      cookies = await signIn(app, { ...grace, role: "member" });
      const company = await createCompany();
      // Losing access is decided by Entra at the recheck; here it has already happened.
      await db
        .updateTable("users")
        .set({ deactivated_at: new Date() })
        .where("entra_object_id", "=", grace.entraObjectId)
        .execute();

      cookies = await signIn(app, { ...ADA, role: "member" });
      const [entry] = (await history(`/companies/${company.id}`)).items;
      expect(entry?.author).toMatchObject({ displayName: "Grace Hopper", deactivated: true });
    });
  });

  describe("is append-only", () => {
    it("refuses to change or remove an entry, even straight in the database", async () => {
      const company = await createCompany();
      await expect(sql`update history_entries set kind = 'edited'`.execute(db)).rejects.toThrow(
        /cannot be changed or removed/,
      );
      await expect(sql`delete from history_entries`.execute(db)).rejects.toThrow(
        /cannot be changed or removed/,
      );
      const page = await history(`/companies/${company.id}`);
      expect(page.items.map((entry) => entry.kind)).toEqual(["created"]);
    });
  });
});
