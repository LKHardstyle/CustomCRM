import { isProblem, problemSchema, salesContractSchema } from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { asSales, contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed, MISSING_ID } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * Editing sales Contracts (#85): their lines, Discount and start date, by the Company's Owners and
 * Admins, and their History. The server's today is 2026-12-09.
 */
describe.runIf(url)("Editing sales Contracts", () => {
  const t = interactionsBed(url ?? "");
  const { createCompany, invalidPaths } = t;
  const { product, editProduct } = dealHelpers(t);
  const contracts = contractHelpers(t);
  const { ownedCompany, edit, contract, history, setPeriod } = contracts;
  // Every Contract here is a sales Contract.
  const entered = async (companyId: string, body: object) =>
    salesContractSchema.parse(await contracts.entered(companyId, body));
  const edited = async (id: string, body: object) =>
    salesContractSchema.parse(await contracts.edited(id, body));

  function expectProblem(res: LightMyRequestResponse, status: number, name: string) {
    expect(res.statusCode).toBe(status);
    expect(problemSchema.parse(res.json()).type).toBe(`urn:customcrm:problem:${name}`);
  }

  /** Globex (owned by Ada), a Licence and a Support plan, and a Contract for 2 Licences. */
  async function aContract(term: "ongoing" | "one-time" = "ongoing", discount?: object) {
    const globex = await ownedCompany();
    const licence = await product("Licence", 49_900);
    const support = await product("Support plan", 12_000);
    const sale = asSales(
      await entered(globex.id, {
        kind: "sales",
        term,
        startDate: "2026-06-01",
        lines: [{ productId: licence.id, quantity: 2 }],
        ...(discount === undefined ? {} : { discount }),
      }),
    );
    return { globex, licence, support, sale };
  }

  it("adds and removes lines; a line that stays keeps its price, one added takes today's", async () => {
    const { licence, support, sale } = await aContract();
    await editProduct(licence.id, { version: licence.version, price: 59_900 });

    const added = await edited(sale.id, {
      version: 1,
      lines: [
        { productId: licence.id, quantity: 3 },
        { productId: support.id, quantity: 1 },
      ],
    });
    expect(
      asSales(added).lines.map((line) => [line.product.name, line.quantity, line.price]),
    ).toEqual([
      ["Licence", 3, 49_900],
      ["Support plan", 1, 12_000],
    ]);
    expect(added).toMatchObject({ subtotal: 161_700, total: 161_700, version: 2 });

    const removed = await edited(sale.id, {
      version: 2,
      lines: [{ productId: support.id, quantity: 1 }],
    });
    expect(asSales(removed).lines.map((line) => line.product.name)).toEqual(["Support plan"]);
    expect(removed).toMatchObject({ endDate: null, running: true, version: 3 });

    // Removed and added again, it takes the Product's price now.
    const again = await edited(sale.id, {
      version: 3,
      lines: [
        { productId: support.id, quantity: 1 },
        { productId: licence.id, quantity: 1 },
      ],
    });
    expect(asSales(again).lines.map((line) => line.price)).toEqual([12_000, 59_900]);
  });

  it("keeps a retired Product already on it, and refuses one newly added", async () => {
    const { licence, support, sale } = await aContract();
    await editProduct(licence.id, { version: licence.version, retired: true });
    await editProduct(support.id, { version: support.version, retired: true });

    const kept = await edited(sale.id, {
      version: 1,
      lines: [{ productId: licence.id, quantity: 5 }],
    });
    expect(asSales(kept).lines[0]?.product).toMatchObject({ name: "Licence", retired: true });

    const res = await edit(sale.id, {
      version: 2,
      lines: [
        { productId: licence.id, quantity: 5 },
        { productId: support.id, quantity: 1 },
      ],
    });
    expect(invalidPaths(res)).toEqual(["/lines/1/productId"]);
  });

  it("ends an ongoing Contract on the day its last line is removed, and adds nothing to it after", async () => {
    const { licence, sale } = await aContract();

    const ended = await edited(sale.id, { version: 1, lines: [] });
    expect(ended).toMatchObject({
      endDate: "2026-12-09",
      running: false,
      lines: [],
      subtotal: 0,
      total: 0,
    });

    const res = await edit(sale.id, {
      version: ended.version,
      lines: [{ productId: licence.id, quantity: 1 }],
    });
    expectProblem(res, 409, "contract-ended");
    expect(await contract(sale.id)).toEqual(ended);
  });

  it("refuses to remove a one-time Contract's last line", async () => {
    const { sale } = await aContract("one-time");
    expect(invalidPaths(await edit(sale.id, { version: 1, lines: [] }))).toEqual(["/lines"]);
    expect(asSales(await contract(sale.id)).lines).toHaveLength(1);
  });

  it("recomputes a one-time Contract's runsUntil from a new start date and the period now", async () => {
    const { sale } = await aContract("one-time");
    expect(sale.runsUntil).toBe("2027-05-31");

    await setPeriod(3);
    const moved = await edited(sale.id, { version: 1, startDate: "2026-11-15" });
    expect(moved).toMatchObject({ startDate: "2026-11-15", runsUntil: "2027-02-14" });

    // Changing only the lines leaves it where it is, whatever the period is now.
    await setPeriod(24);
    const relined = await edited(sale.id, {
      version: 2,
      lines: [{ productId: sale.lines[0]?.product.id, quantity: 3 }],
    });
    expect(asSales(relined).runsUntil).toBe("2027-02-14");
  });

  it("moves an ongoing Contract's start date, into the future too", async () => {
    const { sale } = await aContract();
    const moved = await edited(sale.id, { version: 1, startDate: "2027-01-01" });
    expect(moved).toMatchObject({ startDate: "2027-01-01", runsUntil: null, running: false });
  });

  it("keeps a percentage Discount a percentage when lines change", async () => {
    const percent = await aContract("ongoing", { kind: "percent", value: 10 });
    // 49,900 × 2 = 99,800, less 10%.
    expect(percent.sale).toMatchObject({ subtotal: 99_800, discountAmount: 9_980, total: 89_820 });
    const morePercent = await edited(percent.sale.id, {
      version: 1,
      lines: [
        { productId: percent.licence.id, quantity: 2 },
        { productId: percent.support.id, quantity: 1 },
      ],
    });
    expect(morePercent).toMatchObject({
      discount: { kind: "percent", value: 10 },
      subtotal: 111_800,
      discountAmount: 11_180,
      total: 100_620,
    });
  });

  it("keeps an amount Discount the same amount, the total never below zero", async () => {
    const { licence, support, sale } = await aContract("ongoing", {
      kind: "amount",
      value: 50_000,
    });
    expect(sale).toMatchObject({ subtotal: 99_800, discountAmount: 50_000, total: 49_800 });

    const fewer = await edited(sale.id, {
      version: 1,
      lines: [{ productId: support.id, quantity: 1 }],
    });
    expect(fewer).toMatchObject({
      discount: { kind: "amount", value: 50_000 },
      subtotal: 12_000,
      discountAmount: 12_000,
      total: 0,
    });

    const more = await edited(sale.id, {
      version: 2,
      lines: [{ productId: licence.id, quantity: 2 }],
    });
    expect(more).toMatchObject({ subtotal: 99_800, discountAmount: 50_000, total: 49_800 });

    const none = await edited(sale.id, { version: 3, discount: null });
    expect(none).toMatchObject({ discount: null, discountAmount: 0, total: 99_800 });
  });

  it("is 403 for a Member who isn't an Owner, before the version is checked", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 49_900);
    const res = await t.asAdmin(`/companies/${globex.id}/contracts`, {
      kind: "sales",
      term: "ongoing",
      startDate: "2026-01-01",
      lines: [{ productId: licence.id, quantity: 1 }],
    });
    const { id } = problemFree(res);

    for (const version of [1, 7]) {
      const refused = await edit(id, { version, discount: { kind: "percent", value: 5 } });
      expect(refused.statusCode).toBe(403);
      expect(isProblem(problemSchema.parse(refused.json()), "role-required")).toBe(true);
    }
    expect(asSales(await contract(id)).discount).toBeNull();
  });

  it("is 409 at a stale version, and 404 for a Contract that doesn't exist", async () => {
    const { sale } = await aContract();
    await edited(sale.id, { version: 1, startDate: "2026-06-02" });
    expectProblem(
      await edit(sale.id, { version: 1, startDate: "2026-06-03" }),
      409,
      "stale-version",
    );
    expectProblem(
      await edit(MISSING_ID, { version: 1, startDate: "2026-06-03" }),
      404,
      "not-found",
    );
  });

  it("writes nothing for an edit that changes nothing", async () => {
    const { licence, sale } = await aContract();
    const same = await edited(sale.id, {
      version: 1,
      startDate: "2026-06-01",
      lines: [{ productId: licence.id, quantity: 2 }],
      discount: null,
    });
    expect(same).toEqual(sale);
    expect((await history(sale.id)).total).toBe(1);
  });

  it("keeps its own History: its entering and each change", async () => {
    const { licence, support, sale } = await aContract("one-time", {
      kind: "percent",
      value: 12.5,
    });
    await edited(sale.id, {
      version: 1,
      startDate: "2026-07-01",
      lines: [
        { productId: licence.id, quantity: 2.5 },
        { productId: support.id, quantity: 1 },
      ],
      discount: { kind: "amount", value: 500 },
    });

    const { items } = await history(sale.id);
    expect(items.map((entry) => [entry.kind, entry.author?.id, entry.changes])).toEqual([
      [
        "edited",
        t.ada.id,
        [
          { field: "startDate", old: "2026-06-01", new: "2026-07-01" },
          { field: "runsUntil", old: "2027-05-31", new: "2027-06-30" },
          { field: "discount", old: "12.5%", new: "500" },
          { field: "lines", old: "Licence × 2", new: "Licence × 2.5" },
          { field: "lines", old: null, new: "Support plan × 1" },
        ],
      ],
      [
        "created",
        t.ada.id,
        [
          { field: "kind", old: null, new: "sales" },
          { field: "term", old: null, new: "one-time" },
          { field: "startDate", old: null, new: "2026-06-01" },
          { field: "runsUntil", old: null, new: "2027-05-31" },
          { field: "discount", old: null, new: "12.5%" },
          { field: "lines", old: null, new: "Licence × 2" },
        ],
      ],
    ]);
  });

  it("lists the end date in History when the last line goes", async () => {
    const { sale } = await aContract();
    await edited(sale.id, { version: 1, lines: [] });
    const [latest] = (await history(sale.id)).items;
    expect(latest?.changes).toEqual([
      { field: "endDate", old: null, new: "2026-12-09" },
      { field: "lines", old: "Licence × 2", new: null },
    ]);
  });
});

/** The id of a Contract an Admin entered, expecting it to be entered. */
function problemFree(res: LightMyRequestResponse): { id: string } {
  expect(res.statusCode).toBe(201);
  return res.json<{ id: string }>();
}
