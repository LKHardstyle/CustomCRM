import {
  companySchema,
  historyPageSchema,
  type Company,
  type Relationship,
} from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * Relationships that follow from Deals (#83, ADR 0007): a Company with an open Deal that has never
 * had a sales Contract is a Prospect. A group with no Deal or Contract keeps what was set by hand.
 */
describe.runIf(url)("Relationships from Deals", () => {
  const t = interactionsBed(url ?? "");
  const { call } = t;
  const { product, opened, edited } = dealHelpers(t);

  /** A Company with these Relationships set by hand. */
  async function companyWith(name: string, relationships: Relationship[]): Promise<Company> {
    const res = await call("POST", "/companies", { name });
    expect(res.statusCode).toBe(201);
    const { id } = companySchema.parse(res.json());
    await t.setByHand(id, relationships);
    return company(id);
  }

  async function company(id: string): Promise<Company> {
    const res = await call("GET", `/companies/${id}`);
    expect(res.statusCode).toBe(200);
    return companySchema.parse(res.json());
  }

  async function companyHistory(id: string) {
    const res = await call("GET", `/companies/${id}/history`);
    expect(res.statusCode).toBe(200);
    return historyPageSchema.parse(res.json()).items;
  }

  async function openDeal(companyId: string) {
    const licence = await product(`Licence ${String(Math.random())}`, 49_900);
    return opened(companyId, {
      title: "Licences",
      expectedCloseDate: "2027-01-31",
      lines: [{ productId: licence.id, quantity: 1 }],
    });
  }

  it("makes a Company with an open Deal a Prospect, naming the Deal as the cause", async () => {
    const globex = await companyWith("Globex", []);

    const opening = await openDeal(globex.id);

    expect((await company(globex.id)).relationships).toEqual(["prospect"]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      kind: "edited",
      author: { id: t.ada.id },
      changes: [{ field: "relationships", old: null, new: "prospect" }],
      cause: { kind: "deal", id: opening.id },
    });
  });

  it("names the Deal its History gives as a cause", async () => {
    const globex = await companyWith("Globex", []);
    const opening = await openDeal(globex.id);

    const res = await call("GET", `/companies/${globex.id}/history`);

    expect(historyPageSchema.parse(res.json()).causes).toEqual({
      deals: { [opening.id]: { title: "Licences", archived: false } },
      contracts: {},
    });
  });

  it("replaces a sales Relationship set by hand, and keeps the other groups as they are", async () => {
    const globex = await companyWith("Globex", ["former-customer", "supplier", "partner"]);

    const opening = await openDeal(globex.id);

    const after = await company(globex.id);
    expect(after.relationships).toEqual(["prospect", "partner", "supplier"]);
    // Prospect follows from the Deal; the groups the rules don't decide yet stay set by hand.
    expect(after.relationshipsSetByHand).toEqual(["partner", "supplier"]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      changes: [
        { field: "relationships", old: "former-customer", new: null },
        { field: "relationships", old: null, new: "prospect" },
      ],
      cause: { kind: "deal", id: opening.id },
    });
  });

  it("records, as the CRM, a hand-set Prospect a Deal confirms now following from it, and nothing for a second Deal", async () => {
    const globex = await companyWith("Globex", ["prospect"]);
    const before = await companyHistory(globex.id);

    const first = await openDeal(globex.id);
    await openDeal(globex.id);

    const after = await company(globex.id);
    expect(after.relationships).toEqual(["prospect"]);
    // It follows from the Deals now, not from the hand that set it.
    expect(after.relationshipsSetByHand).toEqual([]);
    const history = await companyHistory(globex.id);
    expect(history.slice(1)).toEqual(before);
    expect(history[0]).toMatchObject({
      kind: "edited",
      author: null,
      changes: [{ field: "relationshipsSetByHand", old: "prospect", new: null }],
      cause: { kind: "deal", id: first.id },
    });
  });

  it("leaves a Company with Relationships set by hand and no Deal unchanged", async () => {
    const initech = await companyWith("Initech", ["customer", "partner"]);
    const before = await companyHistory(initech.id);
    const globex = await companyWith("Globex", []);

    const opening = await openDeal(globex.id);
    await edited(opening.id, { version: opening.version, title: "Edited" });

    const after = await company(initech.id);
    expect(after.relationships).toEqual(["customer", "partner"]);
    expect(after.relationshipsSetByHand).toEqual(["customer", "partner"]);
    expect(await companyHistory(initech.id)).toEqual(before);
  });

  it("changes no Relationship when a Deal is edited", async () => {
    const globex = await companyWith("Globex", []);
    const opening = await openDeal(globex.id);
    const before = await companyHistory(globex.id);

    await edited(opening.id, { version: opening.version, title: "Edited" });

    expect(await companyHistory(globex.id)).toEqual(before);
  });

  it("names no cause on entries made by hand", async () => {
    const globex = await companyWith("Globex", ["customer"]);
    const entries = await companyHistory(globex.id);
    expect(entries.map((entry) => entry.cause)).toEqual([null]);
  });
});
