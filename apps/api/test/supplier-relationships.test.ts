import { supplySchema, type Contract } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { interactionsBed } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * Relationships that follow from supplier Contracts (#87, ADR 0007): a Supplier while a supplier
 * Contract is running, a Former supplier once none is. The server's today is 2026-12-09.
 */
describe.runIf(url)("Relationships from supplier Contracts", () => {
  const t = interactionsBed(url ?? "");
  const { ownedCompany, company, companyHistory, entered, edited } = contractHelpers(t);

  async function supplier(companyId: string, extra: object = {}): Promise<Contract> {
    const res = await t.asAdmin("/supplies", {
      name: `Paper ${String(Math.random())}`,
      unit: "box",
    });
    expect(res.statusCode).toBe(201);
    const paper = supplySchema.parse(res.json());
    return entered(companyId, {
      kind: "supplier",
      term: "ongoing",
      startDate: "2026-01-01",
      lines: [{ supplyId: paper.id, quantity: 10, price: 450 }],
      ...extra,
    });
  }

  it("makes a Company with a running supplier Contract a Supplier, naming the Contract as the cause", async () => {
    const acme = await ownedCompany("Acme", ["customer"]);

    const running = await supplier(acme.id);

    const after = await company(acme.id);
    expect(after.relationships).toEqual(["customer", "supplier"]);
    expect(after.relationshipsSetByHand).toEqual(["customer"]);
    const [latest] = await companyHistory(acme.id);
    expect(latest).toMatchObject({
      kind: "edited",
      author: { id: t.ada.id },
      changes: [{ field: "relationships", old: null, new: "supplier" }],
      cause: { kind: "contract", id: running.id },
    });
  });

  it("makes a Supplier a Former supplier once the last line is removed", async () => {
    const acme = await ownedCompany();
    const running = await supplier(acme.id);

    await edited(running.id, { version: running.version, lines: [] });

    expect((await company(acme.id)).relationships).toEqual(["former-supplier"]);
    const [latest] = await companyHistory(acme.id);
    expect(latest).toMatchObject({
      author: { id: t.ada.id },
      changes: [
        { field: "relationships", old: "supplier", new: null },
        { field: "relationships", old: null, new: "former-supplier" },
      ],
      cause: { kind: "contract", id: running.id },
    });
  });

  it("keeps a Supplier while another supplier Contract still runs", async () => {
    const acme = await ownedCompany();
    const first = await supplier(acme.id);
    await supplier(acme.id, { term: "one-time" });

    await edited(first.id, { version: first.version, lines: [] });

    expect((await company(acme.id)).relationships).toEqual(["supplier"]);
  });

  it("replaces a Former supplier set by hand, and leaves it while the Contract hasn't started", async () => {
    const acme = await ownedCompany("Acme", ["former-supplier"]);

    await supplier(acme.id, { startDate: "2026-12-10" });
    expect(await company(acme.id)).toMatchObject({
      relationships: ["former-supplier"],
      relationshipsSetByHand: ["former-supplier"],
    });

    await supplier(acme.id);
    expect(await company(acme.id)).toMatchObject({
      relationships: ["supplier"],
      relationshipsSetByHand: [],
    });
  });

  it("keeps a hand-set Supplier given a running supplier Contract, recording as the CRM that it now follows from it", async () => {
    const acme = await ownedCompany("Acme", ["supplier"]);
    const before = await companyHistory(acme.id);

    const running = await supplier(acme.id);

    expect(await company(acme.id)).toMatchObject({
      relationships: ["supplier"],
      relationshipsSetByHand: [],
    });
    const history = await companyHistory(acme.id);
    expect(history.slice(1)).toEqual(before);
    expect(history[0]).toMatchObject({
      kind: "edited",
      author: null,
      changes: [{ field: "relationshipsSetByHand", old: "supplier", new: null }],
      cause: { kind: "contract", id: running.id },
    });
  });

  it("leaves the sales Relationships alone", async () => {
    const acme = await ownedCompany("Acme", ["prospect"]);

    await supplier(acme.id);

    expect(await company(acme.id)).toMatchObject({
      relationships: ["prospect", "supplier"],
      relationshipsSetByHand: ["prospect"],
    });
  });
});
