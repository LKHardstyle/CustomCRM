import { supplySchema, type SupplierContract, type Supply } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { asSupplier, contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed, MISSING_ID } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * Supplier Contracts (#87): what the Team buys from a Supplier, each line a Supply with a quantity
 * and the price agreed with that Supplier. The server's today is 2026-12-09.
 */
describe.runIf(url)("supplier Contracts", () => {
  const t = interactionsBed(url ?? "");
  const { product } = dealHelpers(t);
  const { ownedCompany, enter, entered, edit, edited, endIt, contract, contracts, history } =
    contractHelpers(t);

  async function supply(name: string, unit = "box"): Promise<Supply> {
    const res = await t.asAdmin("/supplies", { name, unit });
    expect(res.statusCode).toBe(201);
    return supplySchema.parse(res.json());
  }

  async function supplier(companyId: string, extra: object = {}): Promise<SupplierContract> {
    const paper = await supply("Printer paper");
    return asSupplier(
      await entered(companyId, {
        kind: "supplier",
        term: "ongoing",
        startDate: "2026-01-01",
        lines: [{ supplyId: paper.id, quantity: 10, price: 450 }],
        ...extra,
      }),
    );
  }

  it("is entered by an Owner, with each Supply's quantity and agreed price", async () => {
    const acme = await ownedCompany("Acme Supplies");
    const paper = await supply("Printer paper");
    const toner = await supply("Toner", "piece");

    const made = await entered(acme.id, {
      kind: "supplier",
      term: "ongoing",
      startDate: "2026-01-01",
      lines: [
        { supplyId: paper.id, quantity: 10, price: 450 },
        { supplyId: toner.id, quantity: 2.5, price: 3_999 },
      ],
      discount: { kind: "percent", value: 10 },
    });

    expect(made).toMatchObject({
      kind: "supplier",
      term: "ongoing",
      company: { id: acme.id, name: "Acme Supplies" },
      startDate: "2026-01-01",
      endDate: null,
      runsUntil: null,
      running: true,
      lines: [
        {
          supply: { id: paper.id, name: "Printer paper", unit: "box" },
          quantity: 10,
          price: 450,
          amount: 4_500,
        },
        {
          supply: { id: toner.id, name: "Toner", unit: "piece" },
          quantity: 2.5,
          price: 3_999,
          amount: 9_998,
        },
      ],
      subtotal: 14_498,
      discountAmount: 1_450,
      total: 13_048,
    });
    expect(await contract(made.id)).toEqual(made);
    expect((await contracts(acme.id)).items).toEqual([made]);
  });

  it("records its entering in its History, each line with its price", async () => {
    const acme = await ownedCompany();
    const made = await supplier(acme.id);

    const [created] = (await history(made.id)).items;
    expect(created).toMatchObject({
      kind: "created",
      changes: expect.arrayContaining([
        { field: "kind", old: null, new: "supplier" },
        { field: "supplies", old: null, new: "Printer paper × 10 at 450" },
      ]) as unknown,
    });
  });

  it("refuses a Supply that doesn't exist, a Product, and a Supply on two lines", async () => {
    const acme = await ownedCompany();
    const paper = await supply("Printer paper");
    const licence = await product("Licence", 49_900);
    const body = (lines: object[]) => ({
      kind: "supplier",
      term: "ongoing",
      startDate: "2026-01-01",
      lines,
    });

    const missing = await enter(acme.id, body([{ supplyId: MISSING_ID, quantity: 1, price: 1 }]));
    expect(missing.statusCode).toBe(400);
    expect(t.invalidPaths(missing)).toEqual(["/lines/0/supplyId"]);

    const sold = await enter(acme.id, body([{ productId: licence.id, quantity: 1 }]));
    expect(sold.statusCode).toBe(400);

    const twice = await enter(
      acme.id,
      body([
        { supplyId: paper.id, quantity: 1, price: 1 },
        { supplyId: paper.id, quantity: 2, price: 1 },
      ]),
    );
    expect(twice.statusCode).toBe(400);
    expect(t.invalidPaths(twice)).toEqual(["/lines/1/supplyId"]);

    const noPrice = await enter(acme.id, body([{ supplyId: paper.id, quantity: 1 }]));
    expect(noPrice.statusCode).toBe(400);
    expect(t.invalidPaths(noPrice)).toEqual(["/lines/0/price"]);
  });

  it("changes a line's price on a running Contract, keeping the old price in History", async () => {
    const acme = await ownedCompany();
    const made = await supplier(acme.id);
    const [line] = made.lines;
    if (line === undefined || !("supply" in line)) throw new Error("A supplier line");

    const repriced = asSupplier(
      await edited(made.id, {
        version: made.version,
        lines: [{ supplyId: line.supply.id, quantity: 10, price: 480 }],
      }),
    );

    expect(repriced.lines).toMatchObject([{ price: 480, amount: 4_800 }]);
    expect(repriced.total).toBe(4_800);
    const [latest] = (await history(made.id)).items;
    expect(latest).toMatchObject({
      kind: "edited",
      author: { id: t.ada.id },
      changes: [
        {
          field: "supplies",
          old: "Printer paper × 10 at 450",
          new: "Printer paper × 10 at 480",
        },
      ],
    });
  });

  it("adds and removes Supplies, and ends on the day its last line is removed", async () => {
    const acme = await ownedCompany();
    const made = await supplier(acme.id);
    const toner = await supply("Toner", "piece");
    const [line] = made.lines;
    if (line === undefined || !("supply" in line)) throw new Error("A supplier line");

    const more = asSupplier(
      await edited(made.id, {
        version: made.version,
        lines: [
          { supplyId: line.supply.id, quantity: 10, price: 450 },
          { supplyId: toner.id, quantity: 1, price: 2_000 },
        ],
      }),
    );
    expect(more.lines.map((l) => ("supply" in l ? l.supply.name : ""))).toEqual([
      "Printer paper",
      "Toner",
    ]);

    const ended = await edited(made.id, { version: more.version, lines: [] });
    expect(ended).toMatchObject({ endDate: "2026-12-09", running: false, lines: [], total: 0 });

    const refused = await edit(made.id, {
      version: ended.version,
      lines: [{ supplyId: toner.id, quantity: 1, price: 2_000 }],
    });
    expect(refused.statusCode).toBe(409);
  });

  it("refuses Product lines on a supplier Contract and Supply lines on a sales one", async () => {
    const acme = await ownedCompany();
    const made = await supplier(acme.id);
    const licence = await product("Licence", 49_900);

    const productLine = await edit(made.id, {
      version: made.version,
      lines: [{ productId: licence.id, quantity: 1 }],
    });
    expect(productLine.statusCode).toBe(400);
    expect(t.invalidPaths(productLine)).toEqual(["/lines/0/productId"]);

    const sale = await entered(acme.id, {
      kind: "sales",
      term: "ongoing",
      startDate: "2026-01-01",
      lines: [{ productId: licence.id, quantity: 1 }],
    });
    const paper = await supply("Copy paper");
    const supplyLine = await edit(sale.id, {
      version: sale.version,
      lines: [{ supplyId: paper.id, quantity: 1, price: 100 }],
    });
    expect(supplyLine.statusCode).toBe(400);
    expect(t.invalidPaths(supplyLine)).toEqual(["/lines/0/supplyId"]);
    // A price is the Product's: a sales line takes none.
    const priced = await edit(sale.id, {
      version: sale.version,
      lines: [{ productId: licence.id, quantity: 1, price: 1 }],
    });
    expect(priced.statusCode).toBe(400);
    expect(t.invalidPaths(priced)).toEqual(["/lines/0/price"]);
  });

  it("refuses a partnership Contract's fields, entering or editing, and isn't ended by hand", async () => {
    const acme = await ownedCompany();
    const paper = await supply("Copy paper");
    const withAbout = await enter(acme.id, {
      kind: "supplier",
      term: "ongoing",
      startDate: "2026-01-01",
      lines: [{ supplyId: paper.id, quantity: 1, price: 100 }],
      about: "Paper",
    });
    expect(withAbout.statusCode).toBe(400);

    const made = await supplier(acme.id);
    const texts = await edit(made.id, {
      version: made.version,
      about: "Paper",
      accomplishes: "Printing",
    });
    expect(texts.statusCode).toBe(400);
    expect(t.invalidPaths(texts)).toEqual(["/about", "/accomplishes"]);

    const ended = await endIt(made.id, { version: made.version, endDate: "2026-12-09" });
    expect(ended.statusCode).toBe(400);
    expect((await contract(made.id)).endDate).toBeNull();
  });

  it("can't be entered or changed by a Member who isn't an Owner, but is read by one", async () => {
    const acme = await t.createCompany("Acme Supplies");
    const paper = await supply("Printer paper");
    const body = {
      kind: "supplier",
      term: "one-time",
      startDate: "2026-01-01",
      lines: [{ supplyId: paper.id, quantity: 1, price: 100 }],
    };

    const res = await enter(acme.id, body);
    expect(res.statusCode).toBe(403);

    const byAdmin = await t.asAdmin(`/companies/${acme.id}/contracts`, body);
    expect(byAdmin.statusCode).toBe(201);
    const { id, version } = byAdmin.json<SupplierContract>();
    const change = await edit(id, { version, lines: [] });
    expect(change.statusCode).toBe(403);
    expect((await contract(id)).kind).toBe("supplier");
  });
});
