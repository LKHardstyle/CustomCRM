import {
  archivedCompanyPageSchema,
  companyPageSchema,
  companySchema,
  historyPageSchema,
  isProblem,
  problemSchema,
  type Company,
  type DevSignIn,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { interactionsBed } from "./interactions-bed.ts";
import { signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const ADMIN: DevSignIn = {
  entraObjectId: "6f1c2c1e-0000-4000-8000-00000000ad31",
  displayName: "Ines Admin",
  email: "ines@example.com",
  role: "admin",
};

/** Relationships on Companies (#67): what a Company is to the Team, and their History. */
describe.runIf(url)("Relationships on Companies", () => {
  const t = interactionsBed(url ?? "");
  const { call } = t;

  async function create(body: object): Promise<LightMyRequestResponse> {
    return call("POST", "/companies", { name: "Globex", ...body });
  }

  async function created(body: object): Promise<Company> {
    const res = await create(body);
    expect(res.statusCode).toBe(201);
    return companySchema.parse(res.json());
  }

  async function update(company: Company, body: object): Promise<LightMyRequestResponse> {
    return call("PATCH", `/companies/${company.id}`, { version: company.version, ...body });
  }

  async function updated(company: Company, body: object): Promise<Company> {
    const res = await update(company, body);
    expect(res.statusCode).toBe(200);
    return companySchema.parse(res.json());
  }

  /** Signs in as this User from now on. */
  async function signInAs(user: DevSignIn): Promise<void> {
    t.cookies = await signIn(t.app, user);
  }

  /** The field errors of a 400 problem. */
  function errorsOf(res: LightMyRequestResponse) {
    expect(res.statusCode).toBe(400);
    const problem = problemSchema.parse(res.json());
    if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
    return problem.errors;
  }

  describe("creating a Company", () => {
    it("has none, one or several Relationships, listed on every read", async () => {
      const none = await created({ name: "Initech" });
      expect(none.relationships).toEqual([]);

      const one = await created({ name: "Globex", relationships: ["prospect"] });
      expect(one.relationships).toEqual(["prospect"]);

      // Listed in the app's fixed order, whatever order they were sent in.
      const several = await created({
        name: "Hooli",
        relationships: ["supplier", "partner", "customer"],
      });
      expect(several.relationships).toEqual(["customer", "partner", "supplier"]);

      const read = await call("GET", `/companies/${several.id}`);
      expect(companySchema.parse(read.json())).toEqual(several);
      const list = companyPageSchema.parse((await call("GET", "/companies")).json());
      expect(list.items.map((company) => company.relationships)).toEqual([
        ["prospect"],
        ["customer", "partner", "supplier"],
        [],
      ]);
    });

    it("allows Customer with Supplier, and Partner with anything", async () => {
      expect(
        (await created({ name: "Hooli", relationships: ["customer", "supplier"] })).relationships,
      ).toEqual(["customer", "supplier"]);
      expect(
        (
          await created({
            name: "Initech",
            relationships: ["former-supplier", "partner", "former-customer"],
          })
        ).relationships,
      ).toEqual(["former-customer", "partner", "former-supplier"]);
    });

    it("refuses Prospect with Customer, and Supplier with Former supplier (400)", async () => {
      const both = await create({ relationships: ["prospect", "customer"] });
      expect(errorsOf(both)).toEqual([
        {
          path: "/relationships",
          message: "A company can be only one of Prospect, Customer and Former customer.",
        },
      ]);

      const supplier = await create({ relationships: ["partner", "supplier", "former-supplier"] });
      expect(errorsOf(supplier)).toEqual([
        {
          path: "/relationships",
          message: "A company can be only one of Supplier and Former supplier.",
        },
      ]);

      // Nothing was created.
      expect(companyPageSchema.parse((await call("GET", "/companies")).json()).total).toBe(0);
    });

    it("refuses a value that is no Relationship (400)", async () => {
      expect(t.invalidPaths(await create({ relationships: ["lead"] }))).toEqual([
        "/relationships/0",
      ]);
    });
  });

  describe("changing a Company's Relationships", () => {
    it("lets any User change them, clear them all, or keep them by leaving them out", async () => {
      let globex = await created({ relationships: ["prospect"] });

      globex = await updated(globex, { relationships: ["customer", "partner"] });
      expect(globex.relationships).toEqual(["customer", "partner"]);

      // Leaving them out of an edit keeps them.
      globex = await updated(globex, { city: "Berlin" });
      expect(globex.relationships).toEqual(["customer", "partner"]);

      globex = await updated(globex, { relationships: [] });
      expect(globex.relationships).toEqual([]);
      const read = companySchema.parse((await call("GET", `/companies/${globex.id}`)).json());
      expect(read.relationships).toEqual([]);
    });

    it("refuses a forbidden combination (400), and changes nothing then", async () => {
      const globex = await created({ relationships: ["supplier"] });
      const res = await update(globex, {
        city: "Berlin",
        relationships: ["supplier", "former-supplier"],
      });
      expect(errorsOf(res).map((error) => error.path)).toEqual(["/relationships"]);
      const read = companySchema.parse((await call("GET", `/companies/${globex.id}`)).json());
      expect(read).toMatchObject({ city: null, relationships: ["supplier"], version: 1 });
    });

    it("needs the version the client loaded (409 if stale), and changes nothing then", async () => {
      const globex = await created({ relationships: ["prospect"] });
      await updated(globex, { city: "Berlin" });

      const res = await update(globex, { relationships: ["customer"] });
      expect(res.statusCode).toBe(409);
      expect(isProblem(problemSchema.parse(res.json()), "stale-version")).toBe(true);
      const read = companySchema.parse((await call("GET", `/companies/${globex.id}`)).json());
      expect(read.relationships).toEqual(["prospect"]);
    });
  });

  it("can't change the Relationships of an archived Company (404); archive and restore keep them", async () => {
    await signInAs(ADMIN);
    const globex = await created({ relationships: ["customer", "supplier"] });
    const archive = await call("POST", `/companies/${globex.id}/archive`, {
      version: globex.version,
    });
    expect(archive.statusCode).toBe(204);

    const archived = { ...globex, version: globex.version + 1 };
    expect((await update(archived, { relationships: [] })).statusCode).toBe(404);

    const restored = await call("POST", `/companies/${globex.id}/restore`, {
      version: archived.version,
    });
    expect(restored.statusCode).toBe(200);
    expect(companySchema.parse(restored.json()).relationships).toEqual(["customer", "supplier"]);
  });

  it("lists them in the Archived view's Companies list", async () => {
    await signInAs(ADMIN);
    const globex = await created({ relationships: ["former-customer", "partner"] });
    await call("POST", `/companies/${globex.id}/archive`, { version: globex.version });
    const initech = await created({ name: "Initech" });
    await call("POST", `/companies/${initech.id}/archive`, { version: initech.version });

    const res = await call("GET", "/archived/companies");
    expect(res.statusCode).toBe(200);
    const archived = archivedCompanyPageSchema.parse(res.json());
    expect(archived.items.map((company) => [company.name, company.relationships])).toEqual([
      ["Initech", []],
      ["Globex", ["former-customer", "partner"]],
    ]);
  });

  describe("History", () => {
    const historyOf = async (company: Company) =>
      historyPageSchema.parse((await call("GET", `/companies/${company.id}/history`)).json());

    it("lists each Relationship added and removed, one by one", async () => {
      let globex = await created({ relationships: ["prospect", "partner"] });
      globex = await updated(globex, { relationships: ["customer", "partner", "supplier"] });
      await updated(globex, { relationships: [] });

      const history = await historyOf(globex);
      expect(history.items.map((entry) => [entry.kind, entry.changes])).toEqual([
        [
          "edited",
          [
            { field: "relationships", old: "customer", new: null },
            { field: "relationships", old: "partner", new: null },
            { field: "relationships", old: "supplier", new: null },
          ],
        ],
        [
          "edited",
          [
            { field: "relationships", old: "prospect", new: null },
            { field: "relationships", old: null, new: "customer" },
            { field: "relationships", old: null, new: "supplier" },
          ],
        ],
        [
          "created",
          [
            { field: "name", old: null, new: "Globex" },
            { field: "relationships", old: null, new: "prospect" },
            { field: "relationships", old: null, new: "partner" },
          ],
        ],
      ]);
      expect(history.items[0]?.author?.id).toBe(t.ada.id);
    });

    it("records nothing when the Relationships sent are the ones it has", async () => {
      const globex = await created({ relationships: ["customer"] });
      await updated(globex, { relationships: ["customer", "customer"] });
      expect((await historyOf(globex)).items.map((entry) => entry.kind)).toEqual(["created"]);
    });
  });
});
