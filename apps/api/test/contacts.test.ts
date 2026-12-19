import {
  isProblem,
  problemSchema,
  type Company,
  type ContactPerson,
  type Problem,
} from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, resetDatabase, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();
const MISSING_ID = "00000000-0000-4000-8000-000000000000";

describe.runIf(url)("contacts API", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createMigratedSchema(url ?? ""));
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });
  let cookies: Record<string, string>;
  beforeEach(async () => {
    await resetDatabase(db);
    // Admins may do everything, including archiving.
    cookies = await signIn(app, { ...ADA, role: "admin" });
  });

  async function call(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    payload?: unknown,
  ): Promise<LightMyRequestResponse> {
    return app.inject({
      method,
      url: `/api${path}`,
      headers: CSRF,
      cookies,
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  }

  async function createCompany(body: Record<string, unknown> = {}): Promise<Company> {
    const res = await call("POST", "/companies", { name: "Acme GmbH", ...body });
    expect(res.statusCode).toBe(201);
    return res.json<Company>();
  }

  async function createContactPerson(
    companyId: string,
    body: Record<string, unknown> = {},
  ): Promise<ContactPerson> {
    const res = await call("POST", `/companies/${companyId}/contact-persons`, {
      firstName: "Ada",
      lastName: "Lovelace",
      ...body,
    });
    expect(res.statusCode).toBe(201);
    return res.json<ContactPerson>();
  }

  describe("companies", () => {
    it("creates a company and reads it back", async () => {
      const created = await createCompany({ city: "Berlin", vatId: "DE 123456789" });
      expect(created).toMatchObject({
        name: "Acme GmbH",
        city: "Berlin",
        vatId: "DE123456789",
        contactPersonCount: 0,
        version: 1,
      });

      const res = await call("GET", `/companies/${created.id}`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(created);
    });

    it("rejects invalid input with field errors", async () => {
      const res = await call("POST", "/companies", { name: "", website: "javascript:alert(1)" });
      expect(res.statusCode).toBe(400);
      const problem = problemSchema.parse(res.json());
      if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
      expect(problem.errors.map((e) => e.path).sort()).toEqual(["/name", "/website"]);
    });

    it("rejects a second active company with the same name, ignoring case", async () => {
      await createCompany({ name: "Acme" });
      const res = await call("POST", "/companies", { name: "ACME" });
      expect(res.statusCode).toBe(409);
      expect(res.json<Problem>().detail).toMatch(/already exists/);
    });

    it("lists companies alphabetically with search and paging", async () => {
      await createCompany({ name: "Zeta" });
      await createCompany({ name: "alpha" });
      await createCompany({ name: "Beta", city: "Hamburg" });

      const all = await call("GET", "/companies");
      expect(all.json<{ items: Company[]; total: number }>()).toMatchObject({ total: 3 });
      expect(all.json<{ items: Company[] }>().items.map((c) => c.name)).toEqual([
        "alpha",
        "Beta",
        "Zeta",
      ]);

      const page = await call("GET", "/companies?limit=1&offset=1");
      expect(page.json<{ items: Company[] }>().items.map((c) => c.name)).toEqual(["Beta"]);

      const search = await call("GET", "/companies?search=hamb");
      expect(search.json<{ items: Company[] }>().items.map((c) => c.name)).toEqual(["Beta"]);
    });

    it("treats search wildcards as plain text", async () => {
      await createCompany({ name: "100% Solutions" });
      await createCompany({ name: "1000 Things" });
      // Search matches words (#106): "%" is no word, so "100%" is the word "100", which starts both.
      const res = await call("GET", `/companies?search=${encodeURIComponent("100%")}`);
      expect(res.json<{ items: Company[] }>().items.map((c) => c.name)).toEqual([
        "1000 Things",
        "100% Solutions",
      ]);
      const wildcard = await call("GET", `/companies?search=${encodeURIComponent("%")}`);
      expect(wildcard.json<{ items: Company[] }>().items).toEqual([]);
    });

    it("updates with optimistic locking", async () => {
      const company = await createCompany();
      const first = await call("PATCH", `/companies/${company.id}`, {
        city: "Munich",
        version: 1,
      });
      expect(first.statusCode).toBe(200);
      expect(first.json<Company>()).toMatchObject({ city: "Munich", version: 2 });

      const stale = await call("PATCH", `/companies/${company.id}`, { city: "Köln", version: 1 });
      expect(stale.statusCode).toBe(409);

      const cleared = await call("PATCH", `/companies/${company.id}`, { city: "", version: 2 });
      expect(cleared.json<Company>().city).toBeNull();
    });

    it("archives a company together with its Contact persons", async () => {
      const company = await createCompany();
      const contactPerson = await createContactPerson(company.id);

      const res = await call("POST", `/companies/${company.id}/archive`, { version: 1 });
      expect(res.statusCode).toBe(204);

      expect((await call("GET", `/companies/${company.id}`)).statusCode).toBe(404);
      expect((await call("GET", `/contact-persons/${contactPerson.id}`)).statusCode).toBe(404);
      expect((await call("GET", "/companies")).json<{ total: number }>().total).toBe(0);

      // The data is retained, only hidden.
      const rows = await db.selectFrom("contact_persons").select("archived_at").execute();
      expect(rows[0]?.archived_at).toBeInstanceOf(Date);
    });

    it("frees the name of an archived company for reuse", async () => {
      const company = await createCompany({ name: "Acme" });
      await call("POST", `/companies/${company.id}/archive`, { version: 1 });
      await createCompany({ name: "Acme" });
    });

    it("refuses to archive with a stale version", async () => {
      const company = await createCompany();
      await call("PATCH", `/companies/${company.id}`, { city: "Berlin", version: 1 });
      const res = await call("POST", `/companies/${company.id}/archive`, { version: 1 });
      expect(res.statusCode).toBe(409);
    });

    it("answers 404 for unknown and 400 for malformed ids", async () => {
      expect((await call("GET", `/companies/${MISSING_ID}`)).statusCode).toBe(404);
      expect((await call("GET", "/companies/not-a-uuid")).statusCode).toBe(400);
    });
  });

  describe("Contact persons", () => {
    it("adds Contact persons to a company and lists them by name", async () => {
      const company = await createCompany();
      await createContactPerson(company.id, { firstName: "Grace", lastName: "Hopper" });
      await createContactPerson(company.id, {
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ADA@example.com",
      });

      const list = await call("GET", `/companies/${company.id}/contact-persons`);
      expect(list.statusCode).toBe(200);
      const page = list.json<{ items: ContactPerson[]; total: number }>();
      expect(page.total).toBe(2);
      expect(page.items.map((e) => e.lastName)).toEqual(["Hopper", "Lovelace"]);
      expect(page.items[1]?.email).toBe("ada@example.com");

      const refreshed = await call("GET", `/companies/${company.id}`);
      expect(refreshed.json<Company>().contactPersonCount).toBe(2);
    });

    it("does not add Contact persons to unknown or archived companies", async () => {
      const missing = await call("POST", `/companies/${MISSING_ID}/contact-persons`, {
        firstName: "A",
        lastName: "B",
      });
      expect(missing.statusCode).toBe(404);

      const company = await createCompany();
      await call("POST", `/companies/${company.id}/archive`, { version: 1 });
      const archived = await call("POST", `/companies/${company.id}/contact-persons`, {
        firstName: "A",
        lastName: "B",
      });
      expect(archived.statusCode).toBe(404);
    });

    it("rejects a duplicate email among active Contact persons", async () => {
      const company = await createCompany();
      await createContactPerson(company.id, { email: "ada@example.com" });
      const res = await call("POST", `/companies/${company.id}/contact-persons`, {
        firstName: "Other",
        lastName: "Person",
        email: "Ada@Example.com",
      });
      expect(res.statusCode).toBe(409);
    });

    it("moves a Contact person to another company (job change)", async () => {
      const from = await createCompany({ name: "Old Corp" });
      const to = await createCompany({ name: "New Corp" });
      const contactPerson = await createContactPerson(from.id);

      const res = await call("PATCH", `/contact-persons/${contactPerson.id}`, {
        companyId: to.id,
        jobTitle: "CTO",
        version: 1,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json<ContactPerson>()).toMatchObject({
        companyId: to.id,
        jobTitle: "CTO",
        version: 2,
      });

      expect(
        (await call("GET", `/companies/${from.id}/contact-persons`)).json<{ total: number }>()
          .total,
      ).toBe(0);
      expect(
        (await call("GET", `/companies/${to.id}/contact-persons`)).json<{ total: number }>().total,
      ).toBe(1);
    });

    it("cannot move a Contact person to an archived company", async () => {
      const from = await createCompany({ name: "Old Corp" });
      const to = await createCompany({ name: "Gone Corp" });
      await call("POST", `/companies/${to.id}/archive`, { version: 1 });
      const contactPerson = await createContactPerson(from.id);

      const res = await call("PATCH", `/contact-persons/${contactPerson.id}`, {
        companyId: to.id,
        version: 1,
      });
      expect(res.statusCode).toBe(404);
    });

    it("updates with optimistic locking", async () => {
      const company = await createCompany();
      const contactPerson = await createContactPerson(company.id);
      await call("PATCH", `/contact-persons/${contactPerson.id}`, {
        phone: "+49 30 1234",
        version: 1,
      });
      const stale = await call("PATCH", `/contact-persons/${contactPerson.id}`, {
        phone: "+49 30 9999",
        version: 1,
      });
      expect(stale.statusCode).toBe(409);
    });

    it("archives a single Contact person", async () => {
      const company = await createCompany();
      const contactPerson = await createContactPerson(company.id);
      const res = await call("POST", `/contact-persons/${contactPerson.id}/archive`, {
        version: 1,
      });
      expect(res.statusCode).toBe(204);
      expect((await call("GET", `/contact-persons/${contactPerson.id}`)).statusCode).toBe(404);
      expect(
        (await call("GET", `/companies/${company.id}`)).json<Company>().contactPersonCount,
      ).toBe(0);
    });

    it("serialises concurrent edits so exactly one wins", async () => {
      const company = await createCompany();
      const contactPerson = await createContactPerson(company.id);
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          call("PATCH", `/contact-persons/${contactPerson.id}`, {
            jobTitle: `Title ${String(i)}`,
            version: 1,
          }),
        ),
      );
      expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409, 409, 409, 409]);
    });
  });

  describe("as a Member", () => {
    let company: Company;
    let contactPerson: ContactPerson;

    beforeEach(async () => {
      // Set up as an Admin, then act as a Member.
      company = await createCompany();
      contactPerson = await createContactPerson(company.id);
      cookies = await signIn(app, { ...ADA, role: "member" });
    });

    it("cannot archive a Company, and nothing changes", async () => {
      const res = await call("POST", `/companies/${company.id}/archive`, { version: 1 });
      expect(res.statusCode).toBe(403);
      expect(res.headers["content-type"]).toContain("application/problem+json");
      expect(res.json<Problem>()).toMatchObject({ status: 403, title: "Forbidden" });
      expect(res.json<Problem>().detail).toMatch(/Admin/);

      const after = await call("GET", `/companies/${company.id}`);
      expect(after.json<Company>()).toMatchObject({ version: 1, contactPersonCount: 1 });
      expect(
        (await call("GET", `/contact-persons/${contactPerson.id}`)).json<ContactPerson>().version,
      ).toBe(1);
    });

    it("cannot archive a Contact person, and nothing changes", async () => {
      const res = await call("POST", `/contact-persons/${contactPerson.id}/archive`, {
        version: 1,
      });
      expect(res.statusCode).toBe(403);
      expect(res.headers["content-type"]).toContain("application/problem+json");
      expect(res.json<Problem>()).toMatchObject({ status: 403, title: "Forbidden" });

      expect(
        (await call("GET", `/contact-persons/${contactPerson.id}`)).json<ContactPerson>().version,
      ).toBe(1);
      expect(
        (await call("GET", `/companies/${company.id}`)).json<Company>().contactPersonCount,
      ).toBe(1);
    });

    it("can view, create, edit and move Companies and Contact persons", async () => {
      expect((await call("GET", "/companies")).statusCode).toBe(200);
      expect((await call("GET", `/companies/${company.id}/contact-persons`)).statusCode).toBe(200);
      const other = await createCompany({ name: "Other GmbH" });
      expect(
        (await call("PATCH", `/companies/${company.id}`, { city: "Berlin", version: 1 }))
          .statusCode,
      ).toBe(200);
      await createContactPerson(company.id, { firstName: "Grace", lastName: "Hopper" });
      const moved = await call("PATCH", `/contact-persons/${contactPerson.id}`, {
        companyId: other.id,
        version: 1,
      });
      expect(moved.statusCode).toBe(200);
      expect(moved.json<ContactPerson>().companyId).toBe(other.id);
    });
  });
});
