import { isProblem, problemSchema, type Deal } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { BEN, interactionsBed, MISSING_ID } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/** Opening Deals (#83): at an active Company, with Users, a Stage and Product lines. */
describe.runIf(url)("Opening Deals", () => {
  const t = interactionsBed(url ?? "");
  const { colleague, createCompany, deactivate, invalidPaths } = t;
  const { product, editProduct, stages, open, opened, deal, deals } = dealHelpers(t);

  it("opens one for the opening User, in the first Stage by default", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 49_900);
    const [qualified] = await stages();
    if (qualified === undefined) throw new Error("There is always a Stage");

    const opening = await opened(globex.id, {
      title: "  Licences for 2027 ",
      expectedCloseDate: "2027-01-31",
      lines: [{ productId: licence.id, quantity: 2 }],
    });

    const ada = { id: t.ada.id, displayName: t.ada.displayName, deactivated: false };
    expect(opening).toEqual({
      id: opening.id,
      company: { id: globex.id, name: "Globex" },
      title: "Licences for 2027",
      users: [ada],
      expectedCloseDate: "2027-01-31",
      state: "open",
      stage: { id: qualified.id, name: "Qualified", position: 1 },
      lines: [
        {
          product: { id: licence.id, name: "Licence", retired: false },
          quantity: 2,
          price: 49_900,
          amount: 99_800,
        },
      ],
      discount: null,
      currency: "EUR",
      subtotal: 99_800,
      discountAmount: 0,
      total: 99_800,
      decided: null,
      createdBy: ada,
      createdAt: opening.createdAt,
      updatedAt: opening.updatedAt,
      version: 1,
    } satisfies Deal);
    expect(await deal(opening.id)).toEqual(opening);
  });

  it("opens one for several Users, in a chosen Stage, with several lines in the order sent", async () => {
    const globex = await createCompany();
    const ben = await colleague();
    const licence = await product("Licence", 49_900);
    const support = await product("Support plan", 12_000);
    const [, proposal] = await stages();

    const opening = await opened(globex.id, {
      title: "Licences and support",
      expectedCloseDate: "2027-03-01",
      userIds: [ben.id, t.ada.id, ben.id],
      stageId: proposal?.id,
      lines: [
        { productId: support.id, quantity: 1.5 },
        { productId: licence.id, quantity: 3 },
      ],
    });

    // Users by name.
    expect(opening.users.map((user) => user.displayName)).toEqual(["Ada Lovelace", "Ben Bauer"]);
    expect(opening.stage?.name).toBe("Proposal");
    expect(
      opening.lines.map((line) => [line.product.name, line.quantity, line.price, line.amount]),
    ).toEqual([
      ["Support plan", 1.5, 12_000, 18_000],
      ["Licence", 3, 49_900, 149_700],
    ]);
    expect(opening.total).toBe(167_700);
    expect((await deals(globex.id)).items).toEqual([opening]);
  });

  it("refuses a blank or 201-character title and a missing expected close date", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 49_900);
    const lines = [{ productId: licence.id, quantity: 1 }];
    for (const title of ["   ", "x".repeat(201)]) {
      expect(
        invalidPaths(await open(globex.id, { title, expectedCloseDate: "2027-01-31", lines })),
      ).toEqual(["/title"]);
    }
    expect(invalidPaths(await open(globex.id, { title: "Licences", lines }))).toEqual([
      "/expectedCloseDate",
    ]);
    await opened(globex.id, { title: "x".repeat(200), expectedCloseDate: "2027-01-31", lines });
  });

  it("refuses no lines, a non-positive quantity, more than 3 decimals and a Product twice", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 49_900);
    const support = await product("Support plan", 12_000);
    const body = (lines: object[]) => ({
      title: "Licences",
      expectedCloseDate: "2027-01-31",
      lines,
    });

    expect(invalidPaths(await open(globex.id, body([])))).toEqual(["/lines"]);
    expect(
      invalidPaths(
        await open(
          globex.id,
          body([
            { productId: licence.id, quantity: 0 },
            { productId: support.id, quantity: -1 },
          ]),
        ),
      ),
    ).toEqual(["/lines/0/quantity", "/lines/1/quantity"]);
    expect(
      invalidPaths(await open(globex.id, body([{ productId: licence.id, quantity: 1.0005 }]))),
    ).toEqual(["/lines/0/quantity"]);
    expect(
      invalidPaths(
        await open(
          globex.id,
          body([
            { productId: licence.id, quantity: 1 },
            { productId: licence.id, quantity: 2 },
          ]),
        ),
      ),
    ).toEqual(["/lines/1/productId"]);
    const smallest = await opened(globex.id, body([{ productId: licence.id, quantity: 0.001 }]));
    expect(smallest.lines[0]?.quantity).toBe(0.001);
  });

  it("names a retired or unknown Product, a Deactivated User and an unknown Stage at their place", async () => {
    const globex = await createCompany();
    const ben = await colleague(BEN);
    await deactivate(ben);
    const licence = await product("Licence", 49_900);
    const old = await product("Old licence", 10_000);
    await editProduct(old.id, { version: old.version, retired: true });

    const res = await open(globex.id, {
      title: "Licences",
      expectedCloseDate: "2027-01-31",
      userIds: [t.ada.id, ben.id],
      stageId: MISSING_ID,
      lines: [
        { productId: licence.id, quantity: 1 },
        { productId: old.id, quantity: 1 },
        { productId: MISSING_ID, quantity: 1 },
      ],
    });
    expect(invalidPaths(res)).toEqual([
      "/lines/1/productId",
      "/lines/2/productId",
      "/stageId",
      "/userIds/1",
    ]);
  });

  it("is 404 at an archived Company, or one that doesn't exist", async () => {
    const globex = await createCompany();
    const licence = await product("Licence", 49_900);
    const archive = await t.asAdmin(`/companies/${globex.id}/archive`, { version: globex.version });
    expect(archive.statusCode).toBe(204);

    for (const id of [globex.id, MISSING_ID]) {
      const res = await open(id, {
        title: "Licences",
        expectedCloseDate: "2027-01-31",
        lines: [{ productId: licence.id, quantity: 1 }],
      });
      expect(res.statusCode).toBe(404);
      expect(isProblem(problemSchema.parse(res.json()), "not-found")).toBe(true);
    }
  });
});
