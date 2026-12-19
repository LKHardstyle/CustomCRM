import { searchDropdownSchema, supplySchema } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { followUpHelpers } from "./follow-ups-bed.ts";
import { BEN, interactionsBed } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/** Every kind of record together in one search (#64, docs/domain/search.md). */
describe.runIf(url)("Search across every kind", () => {
  const t = interactionsBed(url ?? "");
  const { product, opened } = dealHelpers(t);
  const { ownedCompany, entered } = contractHelpers(t);
  const { planned } = followUpHelpers(t);

  function get(params: Record<string, string>) {
    return t.call("GET", `/search?${new URLSearchParams(params).toString()}`);
  }

  it("groups every kind in the fixed order, each with its best 3 and its total", async () => {
    // Four of the first kinds, so that their groups are cut to 3; one or two of the others.
    const zeniths = [];
    for (const n of [1, 2, 3, 4]) zeniths.push(await ownedCompany(`Zenith ${String(n)}`));
    const globex = await ownedCompany("Globex");
    const people = [];
    for (const n of [1, 2, 3, 4]) {
      people.push(await t.createContactPerson(globex.id, "Zenith", `Person ${String(n)}`));
    }
    const [person] = people;
    if (person === undefined) throw new Error("No Contact person");
    const support = await product("Support", 100);
    await opened(globex.id, {
      title: "Zenith rollout",
      expectedCloseDate: "2027-01-31",
      lines: [{ productId: support.id, quantity: 1 }],
    });
    await entered(globex.id, {
      kind: "partnership",
      startDate: "2026-02-01",
      about: "Zenith trade fair",
      accomplishes: "More visitors",
    });
    await planned(globex.id, { description: "Call Zenith back", dueDate: "2026-12-10" });
    await planned(globex.id, { description: "Send Zenith the quote", dueDate: "2026-12-11" });
    await t.logged(globex.id, t.logBody(person, { summary: "Zenith asked for a new quote" }));
    await product("Zenith Licence", 100);
    const supply = await t.asAdmin("/supplies", { name: "Zenith paper", unit: "box" });
    expect(supply.statusCode).toBe(201);
    supplySchema.parse(supply.json());
    await t.colleague({ ...BEN, displayName: "Zenith Bauer" });

    const res = await get({ q: "zenith" });
    expect(res.statusCode, res.body).toBe(200);
    const { groups } = searchDropdownSchema.parse(res.json());
    expect(groups.map((group) => [group.kind, group.results.length, group.total])).toEqual([
      ["company", 3, 4],
      ["contact-person", 3, 4],
      ["deal", 1, 1],
      ["contract", 1, 1],
      ["follow-up", 2, 2],
      ["interaction", 1, 1],
      ["product", 1, 1],
      ["supply", 1, 1],
      ["user", 1, 1],
    ]);
    expect(groups[0]?.results.map((result) => result.title)).toEqual([
      "Zenith 1",
      "Zenith 2",
      "Zenith 3",
    ]);
  });

  it("gives the results page no shortcuts, even for a query that offers some", async () => {
    // "Proposal" is one of the Stages every database starts with.
    const dropdown = await get({ q: "proposal" });
    expect(dropdown.statusCode).toBe(200);
    expect(searchDropdownSchema.parse(dropdown.json()).shortcuts).not.toEqual([]);

    const page = await get({ q: "proposal", type: "deal" });
    expect(page.statusCode).toBe(200);
    // The body as sent, not parsed by a schema that would drop a key it doesn't know.
    expect(Object.keys(page.json<Record<string, unknown>>()).sort()).toEqual([
      "items",
      "kinds",
      "total",
    ]);
  });
});
