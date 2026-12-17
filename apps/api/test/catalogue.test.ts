import {
  isProblem,
  oneTimePeriodSchema,
  PRICE_MAX,
  problemSchema,
  problemType,
  productListSchema,
  productSchema,
  stageListSchema,
  stageSchema,
  type Product,
  type Stage,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { interactionsBed, MISSING_ID } from "./interactions-bed.ts";
import { ADA, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/** The Catalogue (#82): Products, Stages and the one-time period, kept by Admins. */
describe.runIf(url)("the Catalogue", () => {
  const t = interactionsBed(url ?? "");

  /** From here on, calls are made by an Admin. */
  async function asAdmin(): Promise<void> {
    t.cookies = await signIn(t.app, { ...ADA, entraObjectId: "admin", role: "admin" });
  }

  function expectRoleRequired(res: LightMyRequestResponse): void {
    expect(res.statusCode).toBe(403);
    expect(problemSchema.parse(res.json()).type).toBe(problemType("role-required"));
  }

  describe("Products", () => {
    const products = async (query = "") => {
      const res = await t.call("GET", `/products${query}`);
      expect(res.statusCode).toBe(200);
      return productListSchema.parse(res.json());
    };
    const added = async (name: string, price: number): Promise<Product> => {
      const res = await t.call("POST", "/products", { name, price });
      expect(res.statusCode).toBe(201);
      return productSchema.parse(res.json());
    };
    const edited = async (id: string, body: object): Promise<Product> => {
      const res = await t.call("PATCH", `/products/${id}`, body);
      expect(res.statusCode).toBe(200);
      return productSchema.parse(res.json());
    };

    it("are added by an Admin, and listed by name for any User, with the currency", async () => {
      await asAdmin();
      const support = await added("  Support plan ", 12_000);
      expect(support).toMatchObject({ name: "Support plan", price: 12_000, retired: false });
      await added("Licence", 49_900);

      t.cookies = await signIn(t.app, ADA);
      const list = await products();
      expect(list.currency).toBe("EUR");
      expect(list.items.map(({ name, price }) => ({ name, price }))).toEqual([
        { name: "Licence", price: 49_900 },
        { name: "Support plan", price: 12_000 },
      ]);
    });

    it("are renamed and repriced by an Admin, with the version they were loaded at", async () => {
      await asAdmin();
      const licence = await added("Licence", 49_900);
      const renamed = await edited(licence.id, { version: 1, name: "Licence (yearly)" });
      expect(renamed).toMatchObject({ name: "Licence (yearly)", price: 49_900, version: 2 });
      const repriced = await edited(licence.id, { version: 2, price: 0 });
      expect(repriced).toMatchObject({ name: "Licence (yearly)", price: 0, version: 3 });

      const stale = await t.call("PATCH", `/products/${licence.id}`, { version: 2, price: 1 });
      expect(stale.statusCode).toBe(409);
      expect(problemSchema.parse(stale.json()).type).toBe(problemType("stale-version"));
      expect((await products()).items).toEqual([repriced]);
    });

    it("write nothing for an edit that changes nothing", async () => {
      await asAdmin();
      const licence = await added("Licence", 49_900);
      expect(await edited(licence.id, { version: 1, name: "Licence", price: 49_900 })).toEqual(
        licence,
      );
    });

    it("once retired, are listed only with includeRetired, and stay retired", async () => {
      await asAdmin();
      const licence = await added("Licence", 49_900);
      const support = await added("Support plan", 12_000);
      const retired = await edited(licence.id, { version: 1, retired: true });
      expect(retired).toMatchObject({ retired: true, version: 2 });

      expect((await products()).items).toEqual([support]);
      expect((await products("?includeRetired=false")).items).toEqual([support]);
      expect((await products("?includeRetired=true")).items).toEqual([retired, support]);

      // Retiring can't be undone.
      const back = await t.call("PATCH", `/products/${licence.id}`, { version: 2, retired: false });
      expect(t.invalidPaths(back)).toEqual(["/retired"]);
    });

    it("can never be deleted", async () => {
      await asAdmin();
      const licence = await added("Licence", 49_900);
      expect((await t.call("DELETE", `/products/${licence.id}`)).statusCode).toBe(404);
      expect((await products()).items).toEqual([licence]);
    });

    it("have a name unique among active Products, compared case-insensitively", async () => {
      await asAdmin();
      const licence = await added("Licence", 49_900);
      const support = await added("Support plan", 12_000);

      const res = await t.call("POST", "/products", { name: "LICENCE", price: 1 });
      expect(res.statusCode).toBe(409);
      const problem = problemSchema.parse(res.json());
      if (!isProblem(problem, "duplicate")) throw new Error(`Got ${problem.type}`);
      expect(problem.errors).toEqual([
        { path: "/name", message: "An active Product with this name already exists." },
      ]);
      const renamed = await t.call("PATCH", `/products/${support.id}`, {
        version: 1,
        name: "licence",
      });
      expect(renamed.statusCode).toBe(409);

      // A retired Product frees its name.
      await edited(licence.id, { version: 1, retired: true });
      expect(await added("Licence", 59_900)).toMatchObject({ name: "Licence", retired: false });
    });

    it.each([
      { body: { name: " ", price: 1 }, paths: ["/name"] },
      { body: { name: "x".repeat(201), price: 1 }, paths: ["/name"] },
      { body: { name: "Licence", price: -1 }, paths: ["/price"] },
      { body: { name: "Licence", price: 9.99 }, paths: ["/price"] },
      { body: { name: "Licence", price: PRICE_MAX + 1 }, paths: ["/price"] },
      { body: { name: "Licence" }, paths: ["/price"] },
    ])("refuses $body with 400", async ({ body, paths }) => {
      await asAdmin();
      expect(t.invalidPaths(await t.call("POST", "/products", body))).toEqual(paths);
    });

    it("can't be added, renamed, repriced or retired by a Member", async () => {
      expectRoleRequired(await t.call("POST", "/products", { name: "Licence", price: 1 }));
      await asAdmin();
      const licence = await added("Licence", 49_900);
      t.cookies = await signIn(t.app, ADA);
      for (const change of [{ name: "Other" }, { price: 1 }, { retired: true }]) {
        expectRoleRequired(
          await t.call("PATCH", `/products/${licence.id}`, { version: 1, ...change }),
        );
      }
      expect((await products()).items).toEqual([licence]);
    });

    it("answers 404 for a Product that doesn't exist", async () => {
      await asAdmin();
      const res = await t.call("PATCH", `/products/${MISSING_ID}`, { version: 1, price: 1 });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("Stages", () => {
    const stages = async (): Promise<Stage[]> => {
      const res = await t.call("GET", "/stages");
      expect(res.statusCode).toBe(200);
      return stageListSchema.parse(res.json()).items;
    };
    const names = async () => (await stages()).map((stage) => stage.name);
    /** The seeded Stage with this name. */
    const stage = async (name: string): Promise<Stage> => {
      const found = (await stages()).find((s) => s.name === name);
      if (found === undefined) throw new Error(`No Stage ${name}`);
      return found;
    };
    const edit = async (name: string, body: object) =>
      t.call("PATCH", `/stages/${(await stage(name)).id}`, { version: 1, ...body });
    const remove = async (name: string) => t.call("DELETE", `/stages/${(await stage(name)).id}`);

    it("are listed in order, with positions counted from 1", async () => {
      expect((await stages()).map(({ name, position }) => [name, position])).toEqual([
        ["Qualified", 1],
        ["Proposal", 2],
        ["Negotiation", 3],
      ]);
    });

    it("are added by an Admin at the end of the list", async () => {
      await asAdmin();
      const res = await t.call("POST", "/stages", { name: " Contract sent " });
      expect(res.statusCode).toBe(201);
      expect(stageSchema.parse(res.json())).toMatchObject({
        name: "Contract sent",
        position: 4,
        version: 1,
      });
      expect(await names()).toEqual(["Qualified", "Proposal", "Negotiation", "Contract sent"]);
    });

    it("are renamed by an Admin, with the version they were loaded at", async () => {
      await asAdmin();
      const res = await edit("Proposal", { name: "Offer" });
      expect(res.statusCode).toBe(200);
      expect(stageSchema.parse(res.json())).toMatchObject({
        name: "Offer",
        position: 2,
        version: 2,
      });
      expect(await names()).toEqual(["Qualified", "Offer", "Negotiation"]);

      const stale = await t.call("PATCH", `/stages/${(await stage("Offer")).id}`, {
        version: 1,
        name: "Proposal",
      });
      expect(stale.statusCode).toBe(409);
      expect(problemSchema.parse(stale.json()).type).toBe(problemType("stale-version"));
    });

    it("are moved by an Admin to a position, the others keeping their order", async () => {
      await asAdmin();
      expect((await edit("Negotiation", { position: 1 })).statusCode).toBe(200);
      expect(await names()).toEqual(["Negotiation", "Qualified", "Proposal"]);

      const moved = await t.call("PATCH", `/stages/${(await stage("Negotiation")).id}`, {
        version: 2,
        position: 3,
      });
      expect(stageSchema.parse(moved.json())).toMatchObject({ position: 3, version: 3 });
      expect(await names()).toEqual(["Qualified", "Proposal", "Negotiation"]);

      expect((await edit("Qualified", { position: 2 })).statusCode).toBe(200);
      expect((await stages()).map(({ name, position }) => [name, position])).toEqual([
        ["Proposal", 1],
        ["Qualified", 2],
        ["Negotiation", 3],
      ]);
    });

    it("can't be moved past the end of the list", async () => {
      await asAdmin();
      expect(t.invalidPaths(await edit("Qualified", { position: 4 }))).toEqual(["/position"]);
      expect(t.invalidPaths(await edit("Qualified", { position: 0 }))).toEqual(["/position"]);
      expect(await names()).toEqual(["Qualified", "Proposal", "Negotiation"]);
    });

    it("have names unique among Stages, compared case-insensitively", async () => {
      await asAdmin();
      const added = await t.call("POST", "/stages", { name: "proposal" });
      expect(added.statusCode).toBe(409);
      const problem = problemSchema.parse(added.json());
      if (!isProblem(problem, "duplicate")) throw new Error(`Got ${problem.type}`);
      expect(problem.errors).toEqual([
        { path: "/name", message: "A Stage with this name already exists." },
      ]);
      expect((await edit("Qualified", { name: "PROPOSAL" })).statusCode).toBe(409);
      // Its own name, differently written, is no clash.
      expect((await edit("Qualified", { name: "qualified" })).statusCode).toBe(200);
    });

    it("are removed by an Admin, closing the gap", async () => {
      await asAdmin();
      const res = await remove("Proposal");
      expect(res.statusCode).toBe(204);
      expect((await stages()).map(({ name, position }) => [name, position])).toEqual([
        ["Qualified", 1],
        ["Negotiation", 2],
      ]);
      const again = await t.call("POST", "/stages", { name: "Proposal" });
      expect(stageSchema.parse(again.json()).position).toBe(3);
    });

    it("can't all be removed: the last one stays", async () => {
      await asAdmin();
      expect((await remove("Qualified")).statusCode).toBe(204);
      expect((await remove("Proposal")).statusCode).toBe(204);
      const res = await remove("Negotiation");
      expect(res.statusCode).toBe(409);
      const problem = problemSchema.parse(res.json());
      expect(problem.type).toBe(problemType("cannot-remove-stage"));
      expect(problem.detail).toBe("There must always be at least one Stage.");
      expect(await names()).toEqual(["Negotiation"]);
    });

    it("answer 404 for a Stage that doesn't exist", async () => {
      await asAdmin();
      expect((await t.call("DELETE", `/stages/${MISSING_ID}`)).statusCode).toBe(404);
      expect(
        (await t.call("PATCH", `/stages/${MISSING_ID}`, { version: 1, name: "X" })).statusCode,
      ).toBe(404);
    });

    it("can't be added, renamed, moved or removed by a Member", async () => {
      expectRoleRequired(await t.call("POST", "/stages", { name: "Contract sent" }));
      expectRoleRequired(await edit("Qualified", { name: "Lead" }));
      expectRoleRequired(await edit("Qualified", { position: 3 }));
      expectRoleRequired(await remove("Qualified"));
      expect(await names()).toEqual(["Qualified", "Proposal", "Negotiation"]);
    });
  });

  describe("the one-time period", () => {
    const period = async () => {
      const res = await t.call("GET", "/settings/one-time-period");
      expect(res.statusCode).toBe(200);
      return oneTimePeriodSchema.parse(res.json()).months;
    };

    it("is read by any User and set by an Admin", async () => {
      expect(await period()).toBe(12);
      await asAdmin();
      const res = await t.call("PUT", "/settings/one-time-period", { months: 6 });
      expect(res.statusCode).toBe(200);
      expect(oneTimePeriodSchema.parse(res.json())).toEqual({ months: 6 });

      t.cookies = await signIn(t.app, ADA);
      expect(await period()).toBe(6);
    });

    it.each([1, 120])("may be set to %i months", async (months) => {
      await asAdmin();
      const res = await t.call("PUT", "/settings/one-time-period", { months });
      expect(res.statusCode).toBe(200);
      expect(await period()).toBe(months);
    });

    it.each([0, 121, 1.5])("is 400 at /months when set to %s", async (months) => {
      await asAdmin();
      const res = await t.call("PUT", "/settings/one-time-period", { months });
      expect(t.invalidPaths(res)).toEqual(["/months"]);
      expect(await period()).toBe(12);
    });

    it("can't be set by a Member", async () => {
      expectRoleRequired(await t.call("PUT", "/settings/one-time-period", { months: 6 }));
      expect(await period()).toBe(12);
    });
  });
});
