import { isProblem, problemSchema, type Contract } from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed, MISSING_ID } from "./interactions-bed.ts";

const url = testDatabaseUrl();

const PARTNERSHIP = {
  kind: "partnership",
  startDate: "2026-02-01",
  about: "Joint stand at the trade fair",
  accomplishes: "Leads from their visitors, and ours for them",
};

/**
 * Partnership Contracts (#89): entered by the Company's Owners and Admins with what the
 * partnership is about and what it accomplishes, and ended by hand. The server's today is
 * 2026-12-09.
 */
describe.runIf(url)("Partnership Contracts", () => {
  const t = interactionsBed(url ?? "");
  const { createCompany, invalidPaths } = t;
  const { product } = dealHelpers(t);
  const { ownedCompany, enter, entered, edit, edited, end, endIt, contract, contracts, history } =
    contractHelpers(t);

  function expectProblem(res: LightMyRequestResponse, status: number, name: string) {
    expect(res.statusCode).toBe(status);
    expect(problemSchema.parse(res.json()).type).toBe(`urn:customcrm:problem:${name}`);
  }

  it("enters one, which runs from its start date and has no lines or Discount", async () => {
    const globex = await ownedCompany();

    const partnership = await entered(globex.id, PARTNERSHIP);

    const ada = { id: t.ada.id, displayName: t.ada.displayName, deactivated: false };
    expect(partnership).toEqual({
      id: partnership.id,
      company: { id: globex.id, name: "Globex" },
      kind: "partnership",
      startDate: "2026-02-01",
      endDate: null,
      running: true,
      about: "Joint stand at the trade fair",
      accomplishes: "Leads from their visitors, and ours for them",
      createdBy: ada,
      createdAt: partnership.createdAt,
      updatedAt: partnership.updatedAt,
      version: 1,
    } satisfies Contract);
    expect(await contract(partnership.id)).toEqual(partnership);
    expect((await contracts(globex.id)).items).toEqual([partnership]);
    expect((await history(partnership.id)).items).toMatchObject([
      {
        kind: "created",
        changes: [
          { field: "kind", old: null, new: "partnership" },
          { field: "startDate", old: null, new: "2026-02-01" },
          { field: "about", old: null, new: "Joint stand at the trade fair" },
          { field: "accomplishes", old: null, new: "Leads from their visitors, and ours for them" },
        ],
      },
    ]);
  });

  it("trims about and accomplishes, and refuses them blank, missing or over 2,000 characters", async () => {
    const globex = await ownedCompany();

    const trimmed = await entered(globex.id, { ...PARTNERSHIP, about: "  Fairs  " });
    expect(trimmed.kind === "partnership" && trimmed.about).toBe("Fairs");

    expect(invalidPaths(await enter(globex.id, { ...PARTNERSHIP, about: "   " }))).toEqual([
      "/about",
    ]);
    expect(
      invalidPaths(await enter(globex.id, { ...PARTNERSHIP, accomplishes: "x".repeat(2001) })),
    ).toEqual(["/accomplishes"]);
    expect(
      (await enter(globex.id, { ...PARTNERSHIP, accomplishes: "x".repeat(2000) })).statusCode,
    ).toBe(201);
    expect(
      invalidPaths(await enter(globex.id, { kind: "partnership", startDate: "2026-02-01" })),
    ).toEqual(["/about", "/accomplishes"]);
    expect(invalidPaths(await enter(globex.id, { ...PARTNERSHIP, startDate: undefined }))).toEqual([
      "/startDate",
    ]);
  });

  it("refuses lines, a Discount or a term on one", async () => {
    const globex = await ownedCompany();
    const licence = await product("Licence", 49_900);

    for (const extra of [
      { lines: [{ productId: licence.id, quantity: 1 }] },
      { discount: { kind: "percent", value: 10 } },
      { term: "ongoing" },
    ]) {
      const res = await enter(globex.id, { ...PARTNERSHIP, ...extra });
      expect(res.statusCode).toBe(400);
      expect(isProblem(problemSchema.parse(res.json()), "invalid-request")).toBe(true);
    }
    expect((await contracts(globex.id)).total).toBe(0);
  });

  it("is 403 for a Member who isn't an Owner, who may still read them", async () => {
    const globex = await createCompany();

    const res = await enter(globex.id, PARTNERSHIP);
    expect(res.statusCode).toBe(403);
    expect(isProblem(problemSchema.parse(res.json()), "role-required")).toBe(true);

    const byAdmin = await t.asAdmin(`/companies/${globex.id}/contracts`, PARTNERSHIP);
    expect(byAdmin.statusCode).toBe(201);
    const { id } = byAdmin.json<Contract>();
    expect((await contract(id)).kind).toBe("partnership");
  });

  it("ends one by hand on a given day, after which it doesn't run and can't change", async () => {
    const globex = await ownedCompany();
    const partnership = await entered(globex.id, PARTNERSHIP);

    const ended = await end(partnership.id, { version: 1, endDate: "2026-12-01" });
    expect(ended).toMatchObject({ endDate: "2026-12-01", running: false, version: 2 });
    expect(await contract(partnership.id)).toEqual(ended);
    expect((await history(partnership.id)).items[0]).toMatchObject({
      kind: "edited",
      author: { id: t.ada.id },
      changes: [{ field: "endDate", old: null, new: "2026-12-01" }],
    });

    expectProblem(
      await endIt(partnership.id, { version: 2, endDate: "2026-12-09" }),
      409,
      "contract-ended",
    );
    expectProblem(await edit(partnership.id, { version: 2, about: "More" }), 409, "contract-ended");
  });

  it("ends one on its start date, today or a later day, but refuses a day before it starts", async () => {
    const globex = await ownedCompany();
    const first = await entered(globex.id, PARTNERSHIP);
    const second = await entered(globex.id, PARTNERSHIP);
    const third = await entered(globex.id, PARTNERSHIP);

    expect(invalidPaths(await endIt(first.id, { version: 1, endDate: "2026-01-31" }))).toEqual([
      "/endDate",
    ]);
    expect(invalidPaths(await endIt(first.id, { version: 1 }))).toEqual(["/endDate"]);
    expect((await contract(first.id)).endDate).toBeNull();

    expect(await end(first.id, { version: 1, endDate: "2026-02-01" })).toMatchObject({
      endDate: "2026-02-01",
      running: false,
    });
    expect(await end(second.id, { version: 1, endDate: "2026-12-09" })).toMatchObject({
      endDate: "2026-12-09",
      running: false,
    });
    // It still runs until its end date.
    expect(await end(third.id, { version: 1, endDate: "2026-12-10" })).toMatchObject({
      endDate: "2026-12-10",
      running: true,
    });
  });

  it("refuses to end a sales Contract by hand", async () => {
    const globex = await ownedCompany();
    const licence = await product("Licence", 49_900);
    const sale = await entered(globex.id, {
      kind: "sales",
      term: "ongoing",
      startDate: "2026-01-01",
      lines: [{ productId: licence.id, quantity: 1 }],
    });

    expect(invalidPaths(await endIt(sale.id, { version: 1, endDate: "2026-12-09" }))).toEqual([""]);
    expect((await contract(sale.id)).endDate).toBeNull();
  });

  it("is 403 to end one for a Member who isn't an Owner, before the version is checked", async () => {
    const globex = await createCompany();
    const byAdmin = await t.asAdmin(`/companies/${globex.id}/contracts`, PARTNERSHIP);
    const { id } = byAdmin.json<Contract>();

    for (const version of [1, 7]) {
      expectProblem(await endIt(id, { version, endDate: "2026-12-09" }), 403, "role-required");
    }
    expect((await contract(id)).endDate).toBeNull();
  });

  it("is 409 to end one at a stale version, and 404 for one that doesn't exist", async () => {
    const globex = await ownedCompany();
    const partnership = await entered(globex.id, PARTNERSHIP);
    await edited(partnership.id, { version: 1, about: "Fairs" });

    expectProblem(
      await endIt(partnership.id, { version: 1, endDate: "2026-12-09" }),
      409,
      "stale-version",
    );
    expectProblem(await endIt(MISSING_ID, { version: 1, endDate: "2026-12-09" }), 404, "not-found");
  });

  it("edits its start date, about and accomplishes, and refuses lines or a Discount", async () => {
    const globex = await ownedCompany();
    const licence = await product("Licence", 49_900);
    const partnership = await entered(globex.id, PARTNERSHIP);

    const changed = await edited(partnership.id, {
      version: 1,
      startDate: "2026-03-01",
      accomplishes: "  Twice the leads  ",
    });
    expect(changed).toMatchObject({
      startDate: "2026-03-01",
      about: "Joint stand at the trade fair",
      accomplishes: "Twice the leads",
      version: 2,
    });
    expect((await history(partnership.id)).items[0]).toMatchObject({
      changes: [
        { field: "startDate", old: "2026-02-01", new: "2026-03-01" },
        {
          field: "accomplishes",
          old: "Leads from their visitors, and ours for them",
          new: "Twice the leads",
        },
      ],
    });

    expect(
      invalidPaths(
        await edit(partnership.id, {
          version: 2,
          lines: [{ productId: licence.id, quantity: 1 }],
          discount: { kind: "amount", value: 100 },
        }),
      ),
    ).toEqual(["/discount", "/lines"]);
    expect(invalidPaths(await edit(partnership.id, { version: 2, about: "" }))).toEqual(["/about"]);
    // An edit that changes nothing writes nothing.
    expect(
      await edited(partnership.id, { version: 2, about: "Joint stand at the trade fair" }),
    ).toEqual(changed);
  });

  it("refuses about or accomplishes on a sales Contract", async () => {
    const globex = await ownedCompany();
    const licence = await product("Licence", 49_900);
    const sale = await entered(globex.id, {
      kind: "sales",
      term: "ongoing",
      startDate: "2026-01-01",
      lines: [{ productId: licence.id, quantity: 1 }],
    });

    expect(
      invalidPaths(await edit(sale.id, { version: 1, about: "A", accomplishes: "B" })),
    ).toEqual(["/about", "/accomplishes"]);
  });
});
