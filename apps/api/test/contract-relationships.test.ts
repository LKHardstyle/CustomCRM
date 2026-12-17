import type { Contract, Product } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * Relationships that follow from sales Contracts (#85, ADR 0007): a Customer while a sales
 * Contract is running, a Former customer once none is. The server's today is 2026-12-09.
 */
describe.runIf(url)("Relationships from sales Contracts", () => {
  const t = interactionsBed(url ?? "");
  const { product, opened } = dealHelpers(t);
  const { ownedCompany, company, companyHistory, entered, edited } = contractHelpers(t);

  let licence: Product;

  async function sale(companyId: string, extra: object = {}): Promise<Contract> {
    licence = await product(`Licence ${String(Math.random())}`, 49_900);
    return entered(companyId, {
      kind: "sales",
      term: "ongoing",
      startDate: "2026-01-01",
      lines: [{ productId: licence.id, quantity: 1 }],
      ...extra,
    });
  }

  async function openDeal(companyId: string) {
    const offered = await product(`Offer ${String(Math.random())}`, 10_000);
    return opened(companyId, {
      title: "Win-back",
      expectedCloseDate: "2027-01-31",
      lines: [{ productId: offered.id, quantity: 1 }],
    });
  }

  it("makes a Company with a running sales Contract a Customer, naming the Contract as the cause", async () => {
    const globex = await ownedCompany("Globex", ["partner"]);

    const running = await sale(globex.id);

    const after = await company(globex.id);
    expect(after.relationships).toEqual(["customer", "partner"]);
    expect(after.relationshipsSetByHand).toEqual(["partner"]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      kind: "edited",
      author: { id: t.ada.id },
      changes: [{ field: "relationships", old: null, new: "customer" }],
      cause: { kind: "contract", id: running.id },
    });
  });

  it("replaces a hand-set sales group with its first sales Contract, keeping the supplier group set by hand", async () => {
    const globex = await ownedCompany("Globex", ["customer", "supplier"]);

    // 12 months from 2025-12-01 ran until 2026-11-30: the rules make it a Former customer.
    const ended = await sale(globex.id, { term: "one-time", startDate: "2025-12-01" });

    expect(await company(globex.id)).toMatchObject({
      relationships: ["former-customer", "supplier"],
      relationshipsSetByHand: ["supplier"],
    });
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      kind: "edited",
      author: { id: t.ada.id },
      changes: [
        { field: "relationships", old: "customer", new: null },
        { field: "relationships", old: null, new: "former-customer" },
      ],
      cause: { kind: "contract", id: ended.id },
    });
  });

  it("keeps a hand-set Customer given a running sales Contract, recording as the CRM that it now follows from it", async () => {
    const globex = await ownedCompany("Globex", ["customer", "supplier"]);
    const before = await companyHistory(globex.id);

    const running = await sale(globex.id);

    expect(await company(globex.id)).toMatchObject({
      relationships: ["customer", "supplier"],
      relationshipsSetByHand: ["supplier"],
    });
    // The value didn't change, so no Relationship change; only where it comes from.
    const history = await companyHistory(globex.id);
    expect(history.slice(1)).toEqual(before);
    expect(history[0]).toMatchObject({
      kind: "edited",
      author: null,
      changes: [{ field: "relationshipsSetByHand", old: "customer", new: null }],
      cause: { kind: "contract", id: running.id },
    });
  });

  it("makes a Prospect given a sales Contract a Customer", async () => {
    const globex = await ownedCompany();
    await openDeal(globex.id);
    expect((await company(globex.id)).relationships).toEqual(["prospect"]);

    const running = await sale(globex.id);

    expect((await company(globex.id)).relationships).toEqual(["customer"]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      changes: [
        { field: "relationships", old: "prospect", new: null },
        { field: "relationships", old: null, new: "customer" },
      ],
      cause: { kind: "contract", id: running.id },
    });
  });

  it("makes a Customer a Former customer when its last line is removed", async () => {
    const globex = await ownedCompany();
    const running = await sale(globex.id);

    await edited(running.id, { version: running.version, lines: [] });

    expect((await company(globex.id)).relationships).toEqual(["former-customer"]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      changes: [
        { field: "relationships", old: "customer", new: null },
        { field: "relationships", old: null, new: "former-customer" },
      ],
      cause: { kind: "contract", id: running.id },
    });
  });

  it("keeps a Customer while another sales Contract still runs", async () => {
    const globex = await ownedCompany();
    const first = await sale(globex.id);
    await sale(globex.id);

    await edited(first.id, { version: first.version, lines: [] });

    expect((await company(globex.id)).relationships).toEqual(["customer"]);
  });

  it("keeps a Former customer with an open Deal a Former customer", async () => {
    const globex = await ownedCompany();
    const running = await sale(globex.id);
    await edited(running.id, { version: running.version, lines: [] });
    const before = await companyHistory(globex.id);

    await openDeal(globex.id);

    expect((await company(globex.id)).relationships).toEqual(["former-customer"]);
    expect(await companyHistory(globex.id)).toHaveLength(before.length);
  });

  it("makes a Company whose one-time Contract has run out a Former customer, never a Prospect", async () => {
    const globex = await ownedCompany();
    await openDeal(globex.id);

    // 12 months from 2025-12-01 ran until 2026-11-30.
    await sale(globex.id, { term: "one-time", startDate: "2025-12-01" });

    expect((await company(globex.id)).relationships).toEqual(["former-customer"]);
  });

  it("doesn't count a Contract starting tomorrow today", async () => {
    const globex = await ownedCompany("Globex", ["prospect"]);
    const before = await companyHistory(globex.id);

    await sale(globex.id, { startDate: "2026-12-10" });

    const after = await company(globex.id);
    expect(after.relationships).toEqual(["prospect"]);
    expect(after.relationshipsSetByHand).toEqual(["prospect"]);
    expect(await companyHistory(globex.id)).toHaveLength(before.length);
  });

  it("makes a Customer of a Company whose Contract's start date is moved to today", async () => {
    const globex = await ownedCompany();
    const later = await sale(globex.id, { startDate: "2027-01-01" });
    expect((await company(globex.id)).relationships).toEqual([]);

    await edited(later.id, { version: later.version, startDate: "2026-12-09" });

    expect((await company(globex.id)).relationships).toEqual(["customer"]);
  });

  it("takes Customer away when the only running sales Contract's start date moves past today", async () => {
    const globex = await ownedCompany();
    const running = await sale(globex.id);
    expect((await company(globex.id)).relationships).toEqual(["customer"]);

    await edited(running.id, { version: running.version, startDate: "2027-01-01" });

    expect((await company(globex.id)).relationships).toEqual([]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      author: { id: t.ada.id },
      changes: [{ field: "relationships", old: "customer", new: null }],
      cause: { kind: "contract", id: running.id },
    });
  });

  it("replaces a sales Relationship set by hand, and writes nothing more when it stays the same", async () => {
    const globex = await ownedCompany("Globex", ["customer"]);
    const running = await sale(globex.id);
    const before = await companyHistory(globex.id);

    await edited(running.id, {
      version: running.version,
      lines: [{ productId: licence.id, quantity: 2 }],
    });

    const after = await company(globex.id);
    expect(after.relationships).toEqual(["customer"]);
    // It follows from the Contract now, not from the hand that set it.
    expect(after.relationshipsSetByHand).toEqual([]);
    expect(await companyHistory(globex.id)).toHaveLength(before.length);
  });
});
