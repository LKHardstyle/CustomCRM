import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * What a Deal is worth (#83): price × quantity per line, rounded half up to the minor unit,
 * summed, minus the Discount, never below zero. Worked out by hand below.
 */
describe.runIf(url)("A Deal's totals", () => {
  const t = interactionsBed(url ?? "");
  const { createCompany, invalidPaths } = t;
  const { product, editProduct, open, opened, edited, deal } = dealHelpers(t);

  const body = (lines: object[], discount?: object | null) => ({
    title: "Licences",
    expectedCloseDate: "2027-01-31",
    lines,
    ...(discount === undefined ? {} : { discount }),
  });

  it("rounds each line half up to the minor unit before summing", async () => {
    const globex = await createCompany();
    const cable = await product("Cable", 333);
    const screw = await product("Screw", 1);
    const bolt = await product("Bolt", 7);

    const opening = await opened(
      globex.id,
      body([
        // 333 × 1.5 = 499.5 → 500
        { productId: cable.id, quantity: 1.5 },
        // 1 × 0.499 = 0.499 → 0
        { productId: screw.id, quantity: 0.499 },
        // 7 × 0.5 = 3.5 → 4
        { productId: bolt.id, quantity: 0.5 },
      ]),
    );
    expect(opening.lines.map((line) => line.amount)).toEqual([500, 0, 4]);
    expect(opening).toMatchObject({ subtotal: 504, discountAmount: 0, total: 504 });
  });

  it("takes a percentage Discount off, rounded half up", async () => {
    const globex = await createCompany();
    const kit = await product("Kit", 999);

    // 999 × 12.5% = 124.875 → 125
    const opening = await opened(
      globex.id,
      body([{ productId: kit.id, quantity: 1 }], { kind: "percent", value: 12.5 }),
    );
    expect(opening.discount).toEqual({ kind: "percent", value: 12.5 });
    expect(opening).toMatchObject({ subtotal: 999, discountAmount: 125, total: 874 });

    // 999 × 0.05% = 0.4995 → 0
    const tiny = await opened(
      globex.id,
      body([{ productId: kit.id, quantity: 1 }], { kind: "percent", value: 0.05 }),
    );
    expect(tiny).toMatchObject({ subtotal: 999, discountAmount: 0, total: 999 });

    const all = await opened(
      globex.id,
      body([{ productId: kit.id, quantity: 1 }], { kind: "percent", value: 100 }),
    );
    expect(all).toMatchObject({ subtotal: 999, discountAmount: 999, total: 0 });
  });

  it("takes an amount Discount off as it is, and never goes below zero", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 49_900);

    const opening = await opened(
      globex.id,
      body([{ productId: licence.id, quantity: 2 }], { kind: "amount", value: 5_000 }),
    );
    expect(opening.discount).toEqual({ kind: "amount", value: 5_000 });
    expect(opening).toMatchObject({ subtotal: 99_800, discountAmount: 5_000, total: 94_800 });

    const larger = await opened(
      globex.id,
      body([{ productId: licence.id, quantity: 1 }], { kind: "amount", value: 60_000 }),
    );
    expect(larger.discount).toEqual({ kind: "amount", value: 60_000 });
    expect(larger).toMatchObject({ subtotal: 49_900, discountAmount: 49_900, total: 0 });
  });

  it("keeps a percentage a percentage and an amount the same amount when the lines change", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 10_000);

    const percent = await opened(
      globex.id,
      body([{ productId: licence.id, quantity: 1 }], { kind: "percent", value: 10 }),
    );
    const more = await edited(percent.id, {
      version: percent.version,
      lines: [{ productId: licence.id, quantity: 3 }],
    });
    expect(more).toMatchObject({ subtotal: 30_000, discountAmount: 3_000, total: 27_000 });

    const amount = await opened(
      globex.id,
      body([{ productId: licence.id, quantity: 3 }], { kind: "amount", value: 15_000 }),
    );
    const fewer = await edited(amount.id, {
      version: amount.version,
      lines: [{ productId: licence.id, quantity: 1 }],
    });
    expect(fewer).toMatchObject({ subtotal: 10_000, discountAmount: 10_000, total: 0 });
  });

  it("refuses a percentage outside 0–100 or with more than 2 decimals, and a non-positive amount", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 10_000);
    const lines = [{ productId: licence.id, quantity: 1 }];
    for (const discount of [
      { kind: "percent", value: 0 },
      { kind: "percent", value: 100.01 },
      { kind: "percent", value: 1.005 },
      { kind: "amount", value: 0 },
      { kind: "amount", value: 10.5 },
    ]) {
      const paths = invalidPaths(await open(globex.id, body(lines, discount)));
      expect(paths).toEqual(["/discount/value"]);
    }
    expect(invalidPaths(await open(globex.id, body(lines, { kind: "gift", value: 1 })))).toEqual([
      "/discount/kind",
    ]);
  });

  it("keeps each line's price when its Product is repriced", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 49_900);
    const opening = await opened(globex.id, body([{ productId: licence.id, quantity: 2 }]));

    await editProduct(licence.id, { version: licence.version, price: 59_900 });

    const after = await deal(opening.id);
    expect(after.lines[0]?.price).toBe(49_900);
    expect(after.total).toBe(99_800);
    // Changing the quantity keeps the price too.
    const more = await edited(opening.id, {
      version: after.version,
      lines: [{ productId: licence.id, quantity: 3 }],
    });
    expect(more.lines[0]?.price).toBe(49_900);
    expect(more.total).toBe(149_700);
  });

  it("gives a Product removed and added again its current price", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 49_900);
    const support = await product("Support plan", 12_000);
    const opening = await opened(globex.id, body([{ productId: licence.id, quantity: 1 }]));
    const repriced = await editProduct(licence.id, { version: licence.version, price: 59_900 });
    expect(repriced.price).toBe(59_900);

    const without = await edited(opening.id, {
      version: opening.version,
      lines: [{ productId: support.id, quantity: 1 }],
    });
    const again = await edited(opening.id, {
      version: without.version,
      lines: [
        { productId: support.id, quantity: 1 },
        { productId: licence.id, quantity: 1 },
      ],
    });
    expect(again.lines.map((line) => line.price)).toEqual([12_000, 59_900]);
  });
});
