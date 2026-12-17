import { isProblem, problemSchema, type Contract } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { asSales, contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed, MISSING_ID } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * Entering sales Contracts by hand (#85): by the Company's Owners and Admins, ongoing or one-time,
 * with Product lines and an optional Discount. The server's today is 2026-12-09.
 */
describe.runIf(url)("Entering sales Contracts", () => {
  const t = interactionsBed(url ?? "");
  const { createCompany, invalidPaths } = t;
  const { product, editProduct } = dealHelpers(t);
  const { ownedCompany, enter, entered, contract, contracts, setPeriod } = contractHelpers(t);

  it("enters an ongoing one, which runs from its start date", async () => {
    const globex = await ownedCompany();
    const licence = await product("Licence", 49_900);
    const support = await product("Support plan", 12_000);

    const entering = await entered(globex.id, {
      kind: "sales",
      term: "ongoing",
      startDate: "2025-03-01",
      lines: [
        { productId: support.id, quantity: 1.5 },
        { productId: licence.id, quantity: 3 },
      ],
    });

    const ada = { id: t.ada.id, displayName: t.ada.displayName, deactivated: false };
    expect(entering).toEqual({
      id: entering.id,
      company: { id: globex.id, name: "Globex" },
      kind: "sales",
      term: "ongoing",
      startDate: "2025-03-01",
      endDate: null,
      runsUntil: null,
      running: true,
      deal: null,
      lines: [
        {
          product: { id: support.id, name: "Support plan", retired: false },
          quantity: 1.5,
          price: 12_000,
          amount: 18_000,
        },
        {
          product: { id: licence.id, name: "Licence", retired: false },
          quantity: 3,
          price: 49_900,
          amount: 149_700,
        },
      ],
      discount: null,
      currency: "EUR",
      subtotal: 167_700,
      discountAmount: 0,
      total: 167_700,
      createdBy: ada,
      createdAt: entering.createdAt,
      updatedAt: entering.updatedAt,
      version: 1,
    } satisfies Contract);
    expect(await contract(entering.id)).toEqual(entering);
    expect((await contracts(globex.id)).items).toEqual([entering]);
  });

  it("gives a one-time one the period at that moment: it runs until the day before it ends", async () => {
    const globex = await ownedCompany();
    const licence = await product("Licence", 49_900);
    await setPeriod(6);

    const once = await entered(globex.id, {
      kind: "sales",
      term: "one-time",
      startDate: "2026-08-31",
      lines: [{ productId: licence.id, quantity: 1 }],
    });

    // Six months from 31 August is 28 February; it runs until the day before.
    expect(once).toMatchObject({ term: "one-time", runsUntil: "2027-02-27", running: true });

    // Changing the period later moves nothing.
    await setPeriod(1);
    expect(asSales(await contract(once.id)).runsUntil).toBe("2027-02-27");
  });

  it("isn't running before its start date, nor once a one-time one has run out", async () => {
    const globex = await ownedCompany();
    const licence = await product("Licence", 49_900);
    const lines = [{ productId: licence.id, quantity: 1 }];

    const tomorrow = await entered(globex.id, {
      kind: "sales",
      term: "ongoing",
      startDate: "2026-12-10",
      lines,
    });
    const today = await entered(globex.id, {
      kind: "sales",
      term: "ongoing",
      startDate: "2026-12-09",
      lines,
    });
    // 12 months from 2025-12-09 runs until 2026-12-08, yesterday.
    const ranOut = await entered(globex.id, {
      kind: "sales",
      term: "one-time",
      startDate: "2025-12-09",
      lines,
    });
    const lastDay = await entered(globex.id, {
      kind: "sales",
      term: "one-time",
      startDate: "2025-12-10",
      lines,
    });

    expect(tomorrow.running).toBe(false);
    expect(today.running).toBe(true);
    expect(ranOut).toMatchObject({ runsUntil: "2026-12-08", running: false });
    expect(lastDay).toMatchObject({ runsUntil: "2026-12-09", running: true });
  });

  it("works out the totals with either kind of Discount, never below zero", async () => {
    const globex = await ownedCompany();
    const licence = await product("Licence", 49_900);
    const lines = [{ productId: licence.id, quantity: 2.5 }];
    const body = (discount: object) => ({
      kind: "sales",
      term: "ongoing",
      startDate: "2026-01-01",
      lines,
      discount,
    });

    // 49,900 × 2.5 = 124,750; 12.5% of it is 15,593.75, rounded half up.
    expect(await entered(globex.id, body({ kind: "percent", value: 12.5 }))).toMatchObject({
      discount: { kind: "percent", value: 12.5 },
      subtotal: 124_750,
      discountAmount: 15_594,
      total: 109_156,
    });
    expect(await entered(globex.id, body({ kind: "amount", value: 200_000 }))).toMatchObject({
      discount: { kind: "amount", value: 200_000 },
      subtotal: 124_750,
      discountAmount: 124_750,
      total: 0,
    });
  });

  it("is entered by an Admin at any Company", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 49_900);
    const res = await t.asAdmin(`/companies/${globex.id}/contracts`, {
      kind: "sales",
      term: "ongoing",
      startDate: "2026-01-01",
      lines: [{ productId: licence.id, quantity: 1 }],
    });
    expect(res.statusCode).toBe(201);
  });

  it("is 403 for a Member who isn't an Owner, who may still read them", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 49_900);
    const lines = [{ productId: licence.id, quantity: 1 }];

    const res = await enter(globex.id, {
      kind: "sales",
      term: "ongoing",
      startDate: "2026-01-01",
      lines,
    });
    expect(res.statusCode).toBe(403);
    expect(isProblem(problemSchema.parse(res.json()), "role-required")).toBe(true);

    const byAdmin = await t.asAdmin(`/companies/${globex.id}/contracts`, {
      kind: "sales",
      term: "ongoing",
      startDate: "2026-01-01",
      lines,
    });
    const { id } = byAdmin.json<Contract>();
    expect((await contract(id)).id).toBe(id);
    expect((await contracts(globex.id)).total).toBe(1);
  });

  it("refuses no lines, a missing term or start date, and a retired or unknown Product", async () => {
    const globex = await ownedCompany();
    const licence = await product("Licence", 49_900);
    const old = await product("Old licence", 10_000);
    await editProduct(old.id, { version: old.version, retired: true });

    expect(
      invalidPaths(await enter(globex.id, { kind: "sales", term: "ongoing", lines: [] })),
    ).toEqual(["/lines", "/startDate"]);
    expect(
      invalidPaths(
        await enter(globex.id, {
          kind: "sales",
          startDate: "2026-01-01",
          lines: [{ productId: licence.id, quantity: 1 }],
        }),
      ),
    ).toEqual(["/term"]);
    expect(
      invalidPaths(
        await enter(globex.id, {
          kind: "sales",
          term: "one-time",
          startDate: "2026-01-01",
          lines: [
            { productId: licence.id, quantity: 1 },
            { productId: old.id, quantity: 1 },
            { productId: MISSING_ID, quantity: 1 },
          ],
        }),
      ),
    ).toEqual(["/lines/1/productId", "/lines/2/productId"]);
  });

  it("is 404 at an archived Company, or one that doesn't exist", async () => {
    const globex = await ownedCompany();
    const licence = await product("Licence", 49_900);
    const archive = await t.asAdmin(`/companies/${globex.id}/archive`, { version: globex.version });
    expect(archive.statusCode).toBe(204);

    for (const id of [globex.id, MISSING_ID]) {
      const res = await t.asAdmin(`/companies/${id}/contracts`, {
        kind: "sales",
        term: "ongoing",
        startDate: "2026-01-01",
        lines: [{ productId: licence.id, quantity: 1 }],
      });
      expect(res.statusCode).toBe(404);
      expect(isProblem(problemSchema.parse(res.json()), "not-found")).toBe(true);
    }
  });
});
