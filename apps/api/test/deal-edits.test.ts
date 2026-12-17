import { isProblem, problemSchema } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { BEN, interactionsBed, MISSING_ID } from "./interactions-bed.ts";
import { signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/** Editing open Deals (#83), moving them between Stages, and their History. */
describe.runIf(url)("Editing Deals", () => {
  const t = interactionsBed(url ?? "");
  const { colleague, createCompany, deactivate, invalidPaths } = t;
  const { product, editProduct, stages, opened, edit, edited, deal, history } = dealHelpers(t);

  /** Globex, a Licence and a Support plan, and a Deal for 2 Licences opened by Ada. */
  async function aDeal() {
    const globex = await createCompany();
    const licence = await product("Licence", 49_900);
    const support = await product("Support plan", 12_000);
    const opening = await opened(globex.id, {
      title: "Licences",
      expectedCloseDate: "2027-01-31",
      lines: [{ productId: licence.id, quantity: 2 }],
    });
    return { globex, licence, support, opening };
  }

  it("edits every field, by any User, with the version it was loaded at", async () => {
    const { licence, support, opening } = await aDeal();
    const ben = await colleague();
    const [, proposal] = await stages();
    t.cookies = await signIn(t.app, BEN);

    const after = await edited(opening.id, {
      version: 1,
      title: "Licences and support",
      expectedCloseDate: "2027-02-28",
      userIds: [ben.id],
      stageId: proposal?.id,
      lines: [
        { productId: licence.id, quantity: 2.5 },
        { productId: support.id, quantity: 1 },
      ],
      discount: { kind: "percent", value: 10 },
    });

    expect(after).toMatchObject({
      title: "Licences and support",
      expectedCloseDate: "2027-02-28",
      users: [{ id: ben.id, displayName: "Ben Bauer", deactivated: false }],
      stage: { id: proposal?.id, name: "Proposal" },
      discount: { kind: "percent", value: 10 },
      // 49,900 × 2.5 + 12,000 = 136,750; 10% off is 13,675.
      subtotal: 136_750,
      discountAmount: 13_675,
      total: 123_075,
      version: 2,
    });
    expect(after.lines.map((line) => [line.product.name, line.quantity])).toEqual([
      ["Licence", 2.5],
      ["Support plan", 1],
    ]);
    expect(await deal(opening.id)).toEqual(after);

    const noDiscount = await edited(opening.id, { version: 2, discount: null });
    expect(noDiscount).toMatchObject({ discount: null, discountAmount: 0, total: 136_750 });
  });

  it("moves between Stages forwards and back", async () => {
    const { opening } = await aDeal();
    const [qualified, proposal, negotiation] = await stages();

    const forwards = await edited(opening.id, { version: 1, stageId: negotiation?.id });
    expect(forwards.stage?.name).toBe("Negotiation");
    const back = await edited(opening.id, { version: 2, stageId: qualified?.id });
    expect(back.stage?.name).toBe("Qualified");
    const again = await edited(opening.id, { version: 3, stageId: proposal?.id });
    expect(again.stage?.name).toBe("Proposal");

    expect(invalidPaths(await edit(opening.id, { version: 4, stageId: MISSING_ID }))).toEqual([
      "/stageId",
    ]);
  });

  it("is 409 at a stale version, and leaves the Deal as it was", async () => {
    const { opening } = await aDeal();
    await edited(opening.id, { version: 1, title: "First" });

    const res = await edit(opening.id, { version: 1, title: "Second" });
    expect(res.statusCode).toBe(409);
    expect(isProblem(problemSchema.parse(res.json()), "stale-version")).toBe(true);
    expect((await deal(opening.id)).title).toBe("First");
  });

  it("writes nothing for an edit that changes nothing", async () => {
    const { licence, opening } = await aDeal();
    const [qualified] = await stages();

    const same = await edited(opening.id, {
      version: 1,
      title: "Licences",
      expectedCloseDate: "2027-01-31",
      userIds: [t.ada.id],
      stageId: qualified?.id,
      lines: [{ productId: licence.id, quantity: 2 }],
      discount: null,
    });
    expect(same).toEqual(opening);
    expect((await history(opening.id)).items.map((entry) => entry.kind)).toEqual(["created"]);
  });

  it("keeps a Deactivated User and a retired Product already on it, and refuses new ones", async () => {
    const { licence, opening } = await aDeal();
    const ben = await colleague();
    const withBen = await edited(opening.id, { version: 1, userIds: [t.ada.id, ben.id] });
    await deactivate(ben);
    await editProduct(licence.id, { version: licence.version, retired: true });
    const old = await product("Old licence", 1_000);
    await editProduct(old.id, { version: old.version, retired: true });
    const cyd = await colleague({ ...BEN, entraObjectId: "cyd", displayName: "Cyd Chen" });
    await deactivate(cyd);

    const kept = await edited(opening.id, {
      version: withBen.version,
      title: "Still on",
      userIds: [t.ada.id, ben.id],
      lines: [{ productId: licence.id, quantity: 3 }],
    });
    expect(kept.users.find((user) => user.id === ben.id)?.deactivated).toBe(true);
    expect(kept.lines[0]?.product).toEqual({ id: licence.id, name: "Licence", retired: true });

    const res = await edit(opening.id, {
      version: kept.version,
      userIds: [t.ada.id, cyd.id],
      lines: [
        { productId: licence.id, quantity: 3 },
        { productId: old.id, quantity: 1 },
      ],
    });
    expect(invalidPaths(res)).toEqual(["/lines/1/productId", "/userIds/1"]);
  });

  it("is 404 for a Deal that doesn't exist or whose Company is archived", async () => {
    const { globex, opening } = await aDeal();
    const archive = await t.asAdmin(`/companies/${globex.id}/archive`, { version: globex.version });
    expect(archive.statusCode).toBe(204);

    for (const id of [opening.id, MISSING_ID]) {
      const res = await edit(id, { version: 1, title: "Gone" });
      expect(res.statusCode).toBe(404);
      expect(isProblem(problemSchema.parse(res.json()), "not-found")).toBe(true);
    }
  });

  it("lists its opening and each change in its History, newest first", async () => {
    const { licence, support, opening } = await aDeal();
    const ben = await colleague();
    const [, proposal] = await stages();
    await edited(opening.id, {
      version: 1,
      title: "Licences and support",
      stageId: proposal?.id,
      userIds: [ben.id],
      lines: [
        { productId: licence.id, quantity: 3 },
        { productId: support.id, quantity: 1 },
      ],
      discount: { kind: "amount", value: 500 },
    });
    await edited(opening.id, {
      version: 2,
      expectedCloseDate: "2027-03-31",
      lines: [{ productId: support.id, quantity: 1 }],
      discount: { kind: "percent", value: 12.5 },
    });

    const entries = (await history(opening.id)).items;
    expect(
      entries.map(({ kind, author, changes }) => ({ kind, author: author?.displayName, changes })),
    ).toEqual([
      {
        kind: "edited",
        author: "Ada Lovelace",
        changes: [
          { field: "expectedCloseDate", old: "2027-01-31", new: "2027-03-31" },
          { field: "discount", old: "500", new: "12.5%" },
          { field: "lines", old: "Licence × 3", new: null },
        ],
      },
      {
        kind: "edited",
        author: "Ada Lovelace",
        changes: [
          { field: "title", old: "Licences", new: "Licences and support" },
          { field: "stage", old: "Qualified", new: "Proposal" },
          { field: "discount", old: null, new: "500" },
          { field: "users", old: "Ada Lovelace", new: null },
          { field: "users", old: null, new: "Ben Bauer" },
          { field: "lines", old: "Licence × 2", new: "Licence × 3" },
          { field: "lines", old: null, new: "Support plan × 1" },
        ],
      },
      {
        kind: "created",
        author: "Ada Lovelace",
        changes: [
          { field: "title", old: null, new: "Licences" },
          { field: "expectedCloseDate", old: null, new: "2027-01-31" },
          { field: "stage", old: null, new: "Qualified" },
          { field: "users", old: null, new: "Ada Lovelace" },
          { field: "lines", old: null, new: "Licence × 2" },
        ],
      },
    ]);
  });

  it("is 404 for the History of a Deal that doesn't exist", async () => {
    const res = await t.call("GET", `/deals/${MISSING_ID}/history`);
    expect(res.statusCode).toBe(404);
  });

  it("keeps a Stage an open Deal stands in from being removed (409)", async () => {
    const { opening } = await aDeal();
    const [qualified, proposal] = await stages();

    const refused = await t.asAdmin(`/stages/${qualified?.id ?? ""}`, undefined, "DELETE");
    expect(refused.statusCode).toBe(409);
    expect(isProblem(problemSchema.parse(refused.json()), "cannot-remove-stage")).toBe(true);
    expect((await stages()).map((stage) => stage.name)).toEqual([
      "Qualified",
      "Proposal",
      "Negotiation",
    ]);

    // Once it has moved on, the Stage can go.
    await edited(opening.id, { version: 1, stageId: proposal?.id });
    const removed = await t.asAdmin(`/stages/${qualified?.id ?? ""}`, undefined, "DELETE");
    expect(removed.statusCode).toBe(204);
  });
});
