import {
  companyPageSchema,
  companySchema,
  type DevSignIn,
  type Relationship,
} from "@customcrm/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { interactionsBed } from "./interactions-bed.ts";
import { signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const ADMIN: DevSignIn = {
  entraObjectId: "6f1c2c1e-0000-4000-8000-00000000ad68",
  displayName: "Ines Admin",
  email: "ines@example.com",
  role: "admin",
};

/** Filtering the Companies list by Relationship (#68). */
describe.runIf(url)("Filtering Companies by Relationship", () => {
  const t = interactionsBed(url ?? "");
  const { call } = t;

  /** A Company with these Relationships, set by hand before Deals and Contracts (ADR 0007). */
  async function company(name: string, relationships: Relationship[], city?: string) {
    const res = await call("POST", "/companies", { name, city });
    expect(res.statusCode).toBe(201);
    await t.setByHand(companySchema.parse(res.json()).id, relationships);
  }

  /** The names of the Companies the list shows for this query string, and its total. */
  async function listed(queryString: string): Promise<{ names: string[]; total: number }> {
    const res = await call("GET", `/companies?${queryString}`);
    expect(res.statusCode).toBe(200);
    const page = companyPageSchema.parse(res.json());
    return { names: page.items.map((item) => item.name), total: page.total };
  }

  beforeEach(async () => {
    await company("Acme", ["customer", "supplier"], "Hamburg");
    await company("Globex", ["prospect"], "Berlin");
    await company("Hooli", ["partner"], "Hamburg");
    await company("Initech", [], "Hamburg");
    await company("Umbrella", [], "Berlin");
  });

  it("lists the Companies that have the one Relationship chosen", async () => {
    expect(await listed("relationship=customer")).toEqual({ names: ["Acme"], total: 1 });
    expect(await listed("relationship=supplier")).toEqual({ names: ["Acme"], total: 1 });
    expect(await listed("relationship=former-customer")).toEqual({ names: [], total: 0 });
  });

  it("lists the Companies that have any of several Relationships chosen, each once", async () => {
    expect(await listed("relationship=prospect&relationship=partner")).toEqual({
      names: ["Globex", "Hooli"],
      total: 2,
    });
    // Acme has both; it is listed once.
    expect(await listed("relationship=customer&relationship=supplier")).toEqual({
      names: ["Acme"],
      total: 1,
    });
  });

  it('lists the Companies without any Relationship for "none"', async () => {
    expect(await listed("relationship=none")).toEqual({ names: ["Initech", "Umbrella"], total: 2 });
  });

  it('combines "none" with a Relationship the same way: any of them', async () => {
    expect(await listed("relationship=none&relationship=prospect")).toEqual({
      names: ["Globex", "Initech", "Umbrella"],
      total: 3,
    });
  });

  it("works together with search and paging", async () => {
    // Hamburg: Acme, Hooli and Initech. Of those, Hooli is a Partner and Initech has none.
    expect(await listed("search=hamburg&relationship=partner&relationship=none")).toEqual({
      names: ["Hooli", "Initech"],
      total: 2,
    });
    expect(
      await listed("search=hamburg&relationship=partner&relationship=none&limit=1&offset=1"),
    ).toEqual({ names: ["Initech"], total: 2 });
  });

  it("refuses a value that is neither a Relationship nor none with 400", async () => {
    for (const queryString of [
      "relationship=lead",
      "relationship=customer&relationship=Former%20customer",
      "relationship=",
    ]) {
      const res = await call("GET", `/companies?${queryString}`);
      expect(t.invalidPaths(res), queryString).toEqual(["/relationship"]);
    }
  });

  it("is not offered on the Archived view's Companies list", async () => {
    t.cookies = await signIn(t.app, ADMIN);
    expect((await call("GET", "/archived/companies")).statusCode).toBe(200);
    expect((await call("GET", "/archived/companies?relationship=none")).statusCode).toBe(400);
  });
});
