import {
  archivedCompanyPageSchema,
  companyPageSchema,
  companySchema,
  isProblem,
  problemSchema,
  type Company,
  supplySchema,
  type DevSignIn,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { contractHelpers } from "./contracts-bed.ts";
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

const FOLLOW = "Relationships follow from Deals and Contracts.";

/**
 * Relationships on Companies: read-only, following from Deals and Contracts (ADR 0007, #91). Those
 * set by hand before then stay, marked as such.
 */
describe.runIf(url)("Relationships on Companies", () => {
  const t = interactionsBed(url ?? "");
  const { call } = t;
  const { ownedCompany, entered } = contractHelpers(t);

  async function created(name = "Globex"): Promise<Company> {
    const res = await call("POST", "/companies", { name });
    expect(res.statusCode).toBe(201);
    return companySchema.parse(res.json());
  }

  async function read(company: Company): Promise<Company> {
    const res = await call("GET", `/companies/${company.id}`);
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

  describe("no User sets them", () => {
    it("refuses relationships when creating a Company (400), and creates nothing", async () => {
      for (const relationships of [["customer"], [], ["lead"]]) {
        const res = await call("POST", "/companies", { name: "Globex", relationships });
        expect(errorsOf(res), JSON.stringify(relationships)).toEqual([
          { path: "/relationships", message: FOLLOW },
        ]);
      }
      expect(companyPageSchema.parse((await call("GET", "/companies")).json()).total).toBe(0);
    });

    it("refuses relationships when editing a Company (400), and changes nothing", async () => {
      const globex = await created();
      await t.setByHand(globex.id, ["prospect"]);
      for (const relationships of [["customer"], [], ["prospect"]]) {
        const res = await call("PATCH", `/companies/${globex.id}`, {
          version: globex.version,
          city: "Berlin",
          relationships,
        });
        expect(errorsOf(res), JSON.stringify(relationships)).toEqual([
          { path: "/relationships", message: FOLLOW },
        ]);
      }
      expect(await read(globex)).toMatchObject({
        city: null,
        relationships: ["prospect"],
        relationshipsSetByHand: ["prospect"],
        version: 1,
      });
    });
  });

  describe("set by hand before Deals and Contracts", () => {
    it("are listed on every read, in the app's fixed order, marked as set by hand", async () => {
      const hooli = await created("Hooli");
      await t.setByHand(hooli.id, ["supplier", "partner", "customer"]);
      await created("Initech");

      expect(await read(hooli)).toMatchObject({
        relationships: ["customer", "partner", "supplier"],
        relationshipsSetByHand: ["customer", "partner", "supplier"],
      });
      const list = companyPageSchema.parse((await call("GET", "/companies")).json());
      expect(
        list.items.map((company) => [
          company.name,
          company.relationships,
          company.relationshipsSetByHand,
        ]),
      ).toEqual([
        ["Hooli", ["customer", "partner", "supplier"], ["customer", "partner", "supplier"]],
        ["Initech", [], []],
      ]);
    });

    it("stay through editing, archiving and restoring the Company", async () => {
      await signInAs(ADMIN);
      const globex = await created();
      await t.setByHand(globex.id, ["customer", "supplier"]);
      const edited = await call("PATCH", `/companies/${globex.id}`, {
        version: globex.version,
        city: "Berlin",
      });
      expect(edited.statusCode).toBe(200);
      expect(companySchema.parse(edited.json()).relationships).toEqual(["customer", "supplier"]);

      const archive = await call("POST", `/companies/${globex.id}/archive`, { version: 2 });
      expect(archive.statusCode).toBe(204);
      const restored = await call("POST", `/companies/${globex.id}/restore`, { version: 3 });
      expect(restored.statusCode).toBe(200);
      expect(companySchema.parse(restored.json())).toMatchObject({
        relationships: ["customer", "supplier"],
        relationshipsSetByHand: ["customer", "supplier"],
      });
    });

    it("are listed in the Archived view's Companies list", async () => {
      await signInAs(ADMIN);
      const globex = await created();
      await t.setByHand(globex.id, ["former-customer", "partner"]);
      await call("POST", `/companies/${globex.id}/archive`, { version: globex.version });
      const initech = await created("Initech");
      await call("POST", `/companies/${initech.id}/archive`, { version: initech.version });

      const res = await call("GET", "/archived/companies");
      expect(res.statusCode).toBe(200);
      const archived = archivedCompanyPageSchema.parse(res.json());
      expect(archived.items.map((company) => [company.name, company.relationships])).toEqual([
        ["Initech", []],
        ["Globex", ["former-customer", "partner"]],
      ]);
    });
  });
  describe("the set-by-hand filter", () => {
    /** The names of the Companies the list shows for this query string, and its total. */
    async function listed(queryString: string): Promise<{ names: string[]; total: number }> {
      const res = await call("GET", `/companies?${queryString}`);
      expect(res.statusCode).toBe(200);
      const page = companyPageSchema.parse(res.json());
      return { names: page.items.map((item) => item.name), total: page.total };
    }

    async function cityCompany(name: string, city: string): Promise<Company> {
      const res = await call("POST", "/companies", { name, city });
      expect(res.statusCode).toBe(201);
      return companySchema.parse(res.json());
    }

    it("lists exactly the Companies with a Relationship set by hand, alone and combined", async () => {
      const acme = await cityCompany("Acme", "Hamburg");
      await t.setByHand(acme.id, ["customer", "supplier"]);
      const globex = await cityCompany("Globex", "Berlin");
      await t.setByHand(globex.id, ["partner"]);
      const hooli = await cityCompany("Hooli", "Hamburg");
      await t.setByHand(hooli.id, ["prospect"]);
      await cityCompany("Initech", "Hamburg");

      expect(await listed("setByHand=true")).toEqual({
        names: ["Acme", "Globex", "Hooli"],
        total: 3,
      });
      expect(await listed("setByHand=true&search=hamburg")).toEqual({
        names: ["Acme", "Hooli"],
        total: 2,
      });
      expect(await listed("setByHand=true&relationship=partner&relationship=prospect")).toEqual({
        names: ["Globex", "Hooli"],
        total: 2,
      });
      expect(await listed("setByHand=true&search=hamburg&relationship=supplier")).toEqual({
        names: ["Acme"],
        total: 1,
      });
      // Nobody has none set by hand and none at all.
      expect(await listed("setByHand=true&relationship=none")).toEqual({ names: [], total: 0 });
      // Left out, or false, it filters nothing.
      expect((await listed("setByHand=false")).total).toBe(4);
      expect((await listed("")).total).toBe(4);
    });

    it("empties itself as Contracts are entered, group by group", async () => {
      const acme = await ownedCompany("Acme", ["supplier", "partner"]);
      await ownedCompany("Initech");
      const res = await t.asAdmin("/supplies", { name: "Paper", unit: "box" });
      expect(res.statusCode).toBe(201);
      const paper = supplySchema.parse(res.json());

      await entered(acme.id, {
        kind: "supplier",
        term: "ongoing",
        startDate: "2026-01-01",
        lines: [{ supplyId: paper.id, quantity: 10, price: 450 }],
      });
      // Partner is still set by hand.
      expect(await listed("setByHand=true")).toEqual({ names: ["Acme"], total: 1 });

      await entered(acme.id, {
        kind: "partnership",
        startDate: "2026-01-01",
        about: "Joint stand at the trade fair",
        accomplishes: "Leads from their visitors",
      });
      expect(await listed("setByHand=true")).toEqual({ names: [], total: 0 });
      expect((await listed("relationship=supplier&relationship=partner")).names).toEqual(["Acme"]);
    });

    it("refuses a value other than true or false (400)", async () => {
      for (const queryString of ["setByHand=yes", "setByHand=", "setByHand=1"]) {
        const res = await call("GET", `/companies?${queryString}`);
        expect(t.invalidPaths(res), queryString).toEqual(["/setByHand"]);
      }
    });
  });
});
