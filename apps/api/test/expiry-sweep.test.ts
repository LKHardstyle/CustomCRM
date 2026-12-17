import { historyPageSchema, supplySchema, type Contract } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { endDueContracts } from "../src/contracts/sweep.ts";
import { contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed } from "./interactions-bed.ts";
import { ADA, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/**
 * The expiry sweep (#90, Seam 2 of #81): Relationships keep up with time without anyone doing
 * anything. Contracts are entered through the API with the server's today at 2026-12-09; the
 * tests then move the server's clock and run the sweep as the server does.
 */
describe.runIf(url)("the expiry sweep", () => {
  const t = interactionsBed(url ?? "");
  const { product } = dealHelpers(t);
  const { ownedCompany, company, companyHistory, entered, edited, end } = contractHelpers(t);

  async function sale(companyId: string, extra: object = {}): Promise<Contract> {
    const licence = await product(`Licence ${String(Math.random())}`, 49_900);
    return entered(companyId, {
      kind: "sales",
      term: "one-time",
      startDate: "2026-01-15",
      lines: [{ productId: licence.id, quantity: 1 }],
      ...extra,
    });
  }

  /**
   * Moves the server's clock to this moment and runs the sweep, as the server does hourly. Ada
   * signs in again, since her session doesn't last that long.
   */
  async function sweepAt(moment: string): Promise<void> {
    t.travelTo(new Date(moment));
    t.cookies = await signIn(t.app, ADA);
    await endDueContracts(t.db, t.now);
  }

  it("makes a Customer whose one-time Contract has run out a Former customer, authored by the CRM", async () => {
    const globex = await ownedCompany();
    // 12 months from 2026-01-15 runs until 2027-01-14.
    const once = await sale(globex.id);
    expect((await company(globex.id)).relationships).toEqual(["customer"]);

    await sweepAt("2027-01-14T23:30:00.000Z");
    expect((await company(globex.id)).relationships).toEqual(["customer"]);

    await sweepAt("2027-01-15T00:30:00.000Z");

    expect((await company(globex.id)).relationships).toEqual(["former-customer"]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      kind: "edited",
      author: null,
      changes: [
        { field: "relationships", old: "customer", new: null },
        { field: "relationships", old: null, new: "former-customer" },
      ],
      cause: { kind: "contract", id: once.id },
    });
    const res = await t.call("GET", `/companies/${globex.id}/history`);
    expect(historyPageSchema.parse(res.json()).causes).toEqual({
      deals: {},
      contracts: { [once.id]: { kind: "sales", startDate: "2026-01-15", archived: false } },
    });
  });

  it("makes a Supplier whose one-time supplier Contract has run out a Former supplier, authored by the CRM", async () => {
    const acme = await ownedCompany("Acme Supplies");
    const added = await t.asAdmin("/supplies", { name: "Printer paper", unit: "box" });
    expect(added.statusCode).toBe(201);
    const paper = supplySchema.parse(added.json());
    // 12 months from 2026-01-15 runs until 2027-01-14.
    const once = await entered(acme.id, {
      kind: "supplier",
      term: "one-time",
      startDate: "2026-01-15",
      lines: [{ supplyId: paper.id, quantity: 10, price: 450 }],
    });
    expect((await company(acme.id)).relationships).toEqual(["supplier"]);

    await sweepAt("2027-01-14T23:30:00.000Z");
    expect((await company(acme.id)).relationships).toEqual(["supplier"]);

    await sweepAt("2027-01-15T00:30:00.000Z");

    expect((await company(acme.id)).relationships).toEqual(["former-supplier"]);
    const [latest] = await companyHistory(acme.id);
    expect(latest).toMatchObject({
      kind: "edited",
      author: null,
      changes: [
        { field: "relationships", old: "supplier", new: null },
        { field: "relationships", old: null, new: "former-supplier" },
      ],
      cause: { kind: "contract", id: once.id },
    });
  });

  it("writes nothing when it runs a second time", async () => {
    const globex = await ownedCompany();
    await sale(globex.id);
    await sweepAt("2027-01-15T00:30:00.000Z");
    const before = await companyHistory(globex.id);

    const changed = await endDueContracts(t.db, t.now);

    expect(changed).toBe(0);
    expect(await companyHistory(globex.id)).toEqual(before);
    expect((await company(globex.id)).relationships).toEqual(["former-customer"]);
  });

  it("makes a Contract starting on a later day count on its day, replacing what was set by hand", async () => {
    const globex = await ownedCompany("Globex", ["prospect"]);
    const later = await sale(globex.id, { term: "ongoing", startDate: "2026-12-12" });

    await sweepAt("2026-12-11T23:30:00.000Z");
    expect((await company(globex.id)).relationships).toEqual(["prospect"]);

    await sweepAt("2026-12-12T00:30:00.000Z");

    const after = await company(globex.id);
    expect(after.relationships).toEqual(["customer"]);
    expect(after.relationshipsSetByHand).toEqual([]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      author: null,
      changes: [
        { field: "relationships", old: "prospect", new: null },
        { field: "relationships", old: null, new: "customer" },
      ],
      cause: { kind: "contract", id: later.id },
    });
  });

  it("has nothing left to do for a Company a recompute has already caught up", async () => {
    const globex = await ownedCompany();
    await sale(globex.id);
    const ongoing = await sale(globex.id, { term: "ongoing", startDate: "2026-02-01" });
    t.travelTo(new Date("2027-01-20T09:00:00.000Z"));
    t.cookies = await signIn(t.app, ADA);

    // Removing the ongoing one's last line judges the one-time one by today: it ran out already.
    await edited(ongoing.id, { version: ongoing.version, lines: [] });

    expect((await company(globex.id)).relationships).toEqual(["former-customer"]);
    const before = await companyHistory(globex.id);
    expect(before[0]).toMatchObject({
      author: { id: t.ada.id },
      changes: [
        { field: "relationships", old: "customer", new: null },
        { field: "relationships", old: null, new: "former-customer" },
      ],
      cause: { kind: "contract", id: ongoing.id },
    });

    expect(await endDueContracts(t.db, t.now)).toBe(0);
    expect(await companyHistory(globex.id)).toEqual(before);
  });

  it("neither counts nor names as the cause a Contract archived on its own", async () => {
    const globex = await ownedCompany();
    // Runs until 2027-01-14.
    const once = await sale(globex.id);
    // Would start after that ran out, and so be the most recent change, were it not archived.
    const mistake = await sale(globex.id, { term: "ongoing", startDate: "2027-01-16" });
    const archived = await t.call("POST", `/contracts/${mistake.id}/archive`, {
      version: mistake.version,
    });
    expect(archived.statusCode).toBe(204);

    await sweepAt("2027-01-16T00:30:00.000Z");

    expect((await company(globex.id)).relationships).toEqual(["former-customer"]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      author: null,
      changes: [
        { field: "relationships", old: "customer", new: null },
        { field: "relationships", old: null, new: "former-customer" },
      ],
      cause: { kind: "contract", id: once.id },
    });
  });

  it("counts an ongoing sales Contract emptied before its start date for nothing, on that day and after", async () => {
    const globex = await ownedCompany("Globex", ["prospect"]);
    const never = await sale(globex.id, { term: "ongoing", startDate: "2026-12-12" });
    // Its last line removed before it starts: it ends on its start date, so it never runs.
    expect(await edited(never.id, { version: never.version, lines: [] })).toMatchObject({
      endDate: "2026-12-12",
    });
    const before = await companyHistory(globex.id);

    await sweepAt("2026-12-12T00:30:00.000Z");
    await sweepAt("2027-03-01T00:30:00.000Z");
    // A recompute for another reason after that day doesn't count it either.
    await entered(globex.id, {
      kind: "partnership",
      startDate: "2027-03-01",
      about: "Joint stand at the trade fair",
      accomplishes: "Leads from their visitors",
    });

    expect(await company(globex.id)).toMatchObject({
      relationships: ["prospect", "partner"],
      relationshipsSetByHand: ["prospect"],
    });
    expect((await companyHistory(globex.id)).slice(1)).toEqual(before);
  });

  it("counts an ongoing supplier Contract emptied before its start date for nothing, on that day and after", async () => {
    const acme = await ownedCompany("Acme Supplies");
    const added = await t.asAdmin("/supplies", { name: "Printer paper", unit: "box" });
    expect(added.statusCode).toBe(201);
    const paper = supplySchema.parse(added.json());
    const never = await entered(acme.id, {
      kind: "supplier",
      term: "ongoing",
      startDate: "2026-12-12",
      lines: [{ supplyId: paper.id, quantity: 10, price: 450 }],
    });
    await edited(never.id, { version: never.version, lines: [] });

    await sweepAt("2026-12-12T00:30:00.000Z");
    await sweepAt("2027-03-01T00:30:00.000Z");

    expect((await company(acme.id)).relationships).toEqual([]);
  });

  it("takes Partner away on the later day a partnership Contract was ended for, authored by the CRM", async () => {
    const globex = await ownedCompany();
    const partnership = await entered(globex.id, {
      kind: "partnership",
      startDate: "2026-02-01",
      about: "Joint stand at the trade fair",
      accomplishes: "Leads from their visitors",
    });
    await end(partnership.id, { version: partnership.version, endDate: "2026-12-12" });
    expect((await company(globex.id)).relationships).toEqual(["partner"]);

    await sweepAt("2026-12-11T23:30:00.000Z");
    expect((await company(globex.id)).relationships).toEqual(["partner"]);

    await sweepAt("2026-12-12T00:30:00.000Z");

    expect((await company(globex.id)).relationships).toEqual([]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      kind: "edited",
      author: null,
      changes: [{ field: "relationships", old: "partner", new: null }],
      cause: { kind: "contract", id: partnership.id },
    });
  });

  it("counts a partnership Contract ended on its start date for nothing: a Partner set by hand stays", async () => {
    const globex = await ownedCompany("Globex", ["partner"]);
    const never = await entered(globex.id, {
      kind: "partnership",
      startDate: "2026-12-12",
      about: "Joint stand at the trade fair",
      accomplishes: "Leads from their visitors",
    });
    await end(never.id, { version: never.version, endDate: "2026-12-12" });
    const before = await companyHistory(globex.id);

    await sweepAt("2026-12-12T00:30:00.000Z");
    await sweepAt("2027-03-01T00:30:00.000Z");

    expect(await company(globex.id)).toMatchObject({
      relationships: ["partner"],
      relationshipsSetByHand: ["partner"],
    });
    expect(await companyHistory(globex.id)).toEqual(before);
  });

  it("records a User's change and a value the same recompute confirms as two entries, the confirmation by the CRM", async () => {
    const globex = await ownedCompany("Globex", ["supplier"]);
    const added = await t.asAdmin("/supplies", { name: "Printer paper", unit: "box" });
    expect(added.statusCode).toBe(201);
    const paper = supplySchema.parse(added.json());
    // Starts tomorrow, so today it counts for nothing and Supplier stays set by hand.
    await entered(globex.id, {
      kind: "supplier",
      term: "ongoing",
      startDate: "2026-12-10",
      lines: [{ supplyId: paper.id, quantity: 10, price: 450 }],
    });
    const before = await companyHistory(globex.id);
    // The next day, before any sweep, Ada enters a sales Contract.
    t.travelTo(new Date("2026-12-10T09:00:00.000Z"));
    t.cookies = await signIn(t.app, ADA);

    const running = await sale(globex.id, { term: "ongoing", startDate: "2026-12-10" });

    expect(await company(globex.id)).toMatchObject({
      relationships: ["customer", "supplier"],
      relationshipsSetByHand: [],
    });
    const fresh = (await companyHistory(globex.id)).slice(0, -before.length);
    expect(fresh).toHaveLength(2);
    expect(fresh).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          author: expect.objectContaining({ id: t.ada.id }),
          changes: [{ field: "relationships", old: null, new: "customer" }],
          cause: { kind: "contract", id: running.id },
        }),
        expect.objectContaining({
          author: null,
          changes: [{ field: "relationshipsSetByHand", old: "supplier", new: null }],
          cause: { kind: "contract", id: running.id },
        }),
      ]),
    );
  });

  it("names the Contract that ran out among several, and leaves Companies with nothing due alone", async () => {
    const globex = await ownedCompany("Globex");
    const initech = await ownedCompany("Initech");
    await sale(globex.id, { startDate: "2025-12-20" });
    const last = await sale(globex.id, { startDate: "2026-01-10" });
    await sale(initech.id, { term: "ongoing" });
    const initechBefore = await companyHistory(initech.id);

    // They ran until 2026-12-19 and 2027-01-09.
    await sweepAt("2027-01-10T06:00:00.000Z");

    expect((await company(globex.id)).relationships).toEqual(["former-customer"]);
    expect((await companyHistory(globex.id))[0]?.cause).toEqual({ kind: "contract", id: last.id });
    expect((await company(initech.id)).relationships).toEqual(["customer"]);
    expect(await companyHistory(initech.id)).toEqual(initechBefore);
  });
});
