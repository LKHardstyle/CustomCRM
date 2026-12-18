import {
  historyPageSchema,
  isProblem,
  problemSchema,
  problemType,
  supplyPageSchema,
  supplyLinePageSchema,
  supplySchema,
  type HistoryChange,
  type Supply,
  type SupplyLinePage,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { interactionsBed, MISSING_ID } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * Tidying Supplies (#88): Admins rename a Supply, remove its other names, change its unit, and
 * merge one Supply into another. Owners of a Company may only add names (#87).
 */
describe.runIf(url)("tidying Supplies", () => {
  const t = interactionsBed(url ?? "");
  const { ownedCompany } = contractHelpers(t);

  const supply = async (name: string, unit = "box", otherNames: string[] = []): Promise<Supply> => {
    const res = await t.asAdmin("/supplies", { name, unit });
    expect(res.statusCode).toBe(201);
    const made = supplySchema.parse(res.json());
    if (otherNames.length === 0) return made;
    return edited(made, { addNames: otherNames });
  };
  const edit = (supply: Supply, body: object): Promise<LightMyRequestResponse> =>
    t.asAdmin(`/supplies/${supply.id}`, { version: supply.version, ...body }, "PATCH");
  const edited = async (supply: Supply, body: object): Promise<Supply> => {
    const res = await edit(supply, body);
    expect(res.statusCode).toBe(200);
    return supplySchema.parse(res.json());
  };
  const found = async (search: string): Promise<string[]> => {
    const res = await t.call("GET", `/supplies?search=${encodeURIComponent(search)}`);
    expect(res.statusCode).toBe(200);
    return supplyPageSchema.parse(res.json()).items.map((item) => item.name);
  };
  const supplyHistory = async (id: string): Promise<HistoryChange[][]> => {
    const res = await t.call("GET", `/supplies/${id}/history`);
    expect(res.statusCode).toBe(200);
    return historyPageSchema.parse(res.json()).items.map((entry) => entry.changes);
  };
  const problemOf = (res: LightMyRequestResponse) => problemSchema.parse(res.json());

  it("are renamed and given another unit by an Admin, with History", async () => {
    const paper = await supply("Printer paper", "box", ["A4 paper"]);

    const renamed = await edited(paper, { name: " Copy paper ", unit: "ream" });
    expect(renamed).toMatchObject({ name: "Copy paper", otherNames: ["A4 paper"], unit: "ream" });
    expect(renamed.version).toBe(paper.version + 1);
    expect(await found("printer")).toEqual([]);
    expect(await found("copy")).toEqual(["Copy paper"]);

    // A change of case only is a rename too.
    const cased = await edited(renamed, { name: "Copy Paper" });
    expect(cased.name).toBe("Copy Paper");

    expect(await supplyHistory(paper.id)).toEqual([
      [{ field: "name", old: "Copy paper", new: "Copy Paper" }],
      [
        { field: "name", old: "Printer paper", new: "Copy paper" },
        { field: "unit", old: "box", new: "ream" },
      ],
      [{ field: "otherNames", old: null, new: "A4 paper" }],
      [
        { field: "name", old: null, new: "Printer paper" },
        { field: "unit", old: null, new: "box" },
      ],
    ]);
  });

  it("lose other names an Admin removes, in any case, and are no longer found by them", async () => {
    const paper = await supply("Printer paper", "box", ["A4 paper", "Copy paper"]);

    const trimmed = await edited(paper, { removeNames: ["a4 PAPER "] });
    expect(trimmed).toMatchObject({ name: "Printer paper", otherNames: ["Copy paper"] });
    expect(await found("a4")).toEqual([]);
    expect(await found("copy")).toEqual(["Printer paper"]);

    // A removed name is free again, for this Supply or another.
    const toner = await supply("Toner", "piece", ["A4 paper"]);
    expect(toner.otherNames).toEqual(["A4 paper"]);

    expect((await supplyHistory(paper.id))[0]).toEqual([
      { field: "otherNames", old: "A4 paper", new: null },
    ]);
  });

  it("make one of their other names the primary name in one edit", async () => {
    const paper = await supply("Printer paper", "box", ["A4 paper"]);
    const swapped = await edited(paper, {
      removeNames: ["A4 paper"],
      name: "A4 paper",
      addNames: ["Printer paper"],
    });
    expect(swapped).toMatchObject({ name: "A4 paper", otherNames: ["Printer paper"] });
  });

  it("refuses to remove a name that isn't one of their other names", async () => {
    const paper = await supply("Printer paper", "box", ["A4 paper"]);
    await supply("Toner");
    const res = await edit(paper, { removeNames: ["A4 paper", "Printer paper", "Toner"] });
    expect(res.statusCode).toBe(400);
    expect(t.invalidPaths(res)).toEqual(["/removeNames/1", "/removeNames/2"]);
  });

  it("refuses a new name or unit that is empty, and a name another Supply has", async () => {
    const paper = await supply("Printer paper");
    await supply("Toner", "piece", ["Ink"]);

    const empty = await edit(paper, { name: " ", unit: "" });
    expect(empty.statusCode).toBe(400);
    expect(t.invalidPaths(empty).sort()).toEqual(["/name", "/unit"]);

    const taken = await edit(paper, { name: "INK" });
    expect(taken.statusCode).toBe(409);
    const problem = problemOf(taken);
    expect(isProblem(problem, "duplicate") && problem.errors).toEqual([
      { path: "/name", message: "INK is already a name of Toner." },
    ]);

    const nothing = await edit(paper, {});
    expect(nothing.statusCode).toBe(400);
  });

  it("write nothing for an edit that changes nothing", async () => {
    const paper = await supply("Printer paper");
    const same = await edited(paper, { name: "Printer paper", unit: "box" });
    expect(same.version).toBe(paper.version);
    expect(await supplyHistory(paper.id)).toHaveLength(1);
  });

  it.each([
    ["renaming", { name: "Copy paper" }],
    ["removing a name", { removeNames: ["A4 paper"] }],
    ["changing the unit", { unit: "ream" }],
  ])("refuse %s to a Member, even one who owns a Company", async (_, body) => {
    await ownedCompany();
    const paper = await supply("Printer paper", "box", ["A4 paper"]);
    const res = await t.call("PATCH", `/supplies/${paper.id}`, {
      version: paper.version,
      ...body,
    });
    expect(res.statusCode).toBe(403);
    expect(problemOf(res).type).toBe(problemType("role-required"));
    expect(await found("")).toEqual(["Printer paper"]);
  });

  describe("merging", () => {
    const { entered, edit: editContract, contract, history } = contractHelpers(t);
    const merge = (into: Supply, body: object): Promise<LightMyRequestResponse> =>
      t.asAdmin(`/supplies/${into.id}/merge`, { version: into.version, ...body });
    const supplierContract = (companyId: string, lines: object[]) =>
      entered(companyId, { kind: "supplier", term: "ongoing", startDate: "2026-01-01", lines });

    it("moves every Contract line and every name to the Supply that stays, with History", async () => {
      const acme = await ownedCompany("Acme Supplies");
      const globex = await ownedCompany("Globex");
      const paper = await supply("Printer paper", "box", ["Copy paper"]);
      const a4 = await supply("A4 paper", "box", ["Paper A4"]);
      const toner = await supply("Toner", "piece");
      const fromAcme = await supplierContract(acme.id, [
        { supplyId: a4.id, quantity: 10, price: 450 },
        { supplyId: toner.id, quantity: 1, price: 3_999 },
      ]);
      const fromGlobex = await supplierContract(globex.id, [
        { supplyId: paper.id, quantity: 5, price: 500 },
      ]);

      const res = await merge(paper, { supplyId: a4.id });
      expect(res.statusCode).toBe(200);
      const merged = supplySchema.parse(res.json());
      expect(merged).toMatchObject({
        id: paper.id,
        name: "Printer paper",
        otherNames: ["A4 paper", "Copy paper", "Paper A4"],
        unit: "box",
        version: paper.version + 1,
      });

      // Searching by the merged Supply's names finds the one that stays, and only it.
      expect(await found("a4")).toEqual(["Printer paper"]);
      expect(await found("")).toEqual(["Printer paper", "Toner"]);

      const acmeNow = await contract(fromAcme.id);
      expect(acmeNow.kind === "supplier" && acmeNow.lines.map((line) => line.supply)).toEqual([
        { id: paper.id, name: "Printer paper", unit: "box" },
        { id: toner.id, name: "Toner", unit: "piece" },
      ]);
      expect(acmeNow.version).toBe(fromAcme.version + 1);
      // A Contract that had only the Supply that stays is untouched.
      expect((await contract(fromGlobex.id)).version).toBe(fromGlobex.version);

      expect((await supplyHistory(paper.id))[0]).toEqual([
        { field: "merged", old: null, new: "A4 paper" },
        { field: "otherNames", old: null, new: "A4 paper" },
        { field: "otherNames", old: null, new: "Paper A4" },
      ]);
      const [entry] = (await history(fromAcme.id)).items;
      expect(entry).toMatchObject({
        kind: "edited",
        author: { displayName: "Ada Lovelace" },
        changes: [
          { field: "supplies", old: "A4 paper × 10 at 450", new: "Printer paper × 10 at 450" },
        ],
      });

      // The merged Supply is gone: it can't be read, edited or put on a Contract.
      expect((await t.call("GET", `/supplies/${a4.id}/history`)).statusCode).toBe(404);
      expect((await edit(a4, { unit: "ream" })).statusCode).toBe(404);
      const onLine = await editContract(fromAcme.id, {
        version: acmeNow.version,
        lines: [{ supplyId: a4.id, quantity: 1, price: 1 }],
      });
      expect(onLine.statusCode).toBe(400);
      expect(t.invalidPaths(onLine)).toEqual(["/lines/0/supplyId"]);
    });

    it("is refused for a Supply with another unit, and for the Supply itself", async () => {
      const paper = await supply("Printer paper", "box");
      const ream = await supply("A4 paper", " Ream ");

      const units = await merge(paper, { supplyId: ream.id });
      expect(units.statusCode).toBe(400);
      expect(t.invalidPaths(units)).toEqual(["/supplyId"]);

      const itself = await merge(paper, { supplyId: paper.id });
      expect(itself.statusCode).toBe(400);
      expect(t.invalidPaths(itself)).toEqual(["/supplyId"]);

      // In any case, a unit is the same unit.
      const boxes = await supply("Copy paper", "BOX");
      expect((await merge(paper, { supplyId: boxes.id })).statusCode).toBe(200);
    });

    it("is refused while a Contract lists both Supplies, naming its Company", async () => {
      const acme = await ownedCompany("Acme Supplies");
      const paper = await supply("Printer paper");
      const a4 = await supply("A4 paper");
      await supplierContract(acme.id, [
        { supplyId: paper.id, quantity: 1, price: 1 },
        { supplyId: a4.id, quantity: 1, price: 2 },
      ]);

      const res = await merge(paper, { supplyId: a4.id });
      expect(res.statusCode).toBe(409);
      const problem = problemOf(res);
      expect(problem.type).toBe(problemType("supplies-on-one-contract"));
      expect(problem.detail).toContain("Acme Supplies");
      expect(await found("")).toEqual(["A4 paper", "Printer paper"]);
    });

    it("is for Admins only, answers 404 for a missing Supply and 409 for a stale one", async () => {
      await ownedCompany();
      const paper = await supply("Printer paper");
      const a4 = await supply("A4 paper");

      const member = await t.call("POST", `/supplies/${paper.id}/merge`, {
        version: paper.version,
        supplyId: a4.id,
      });
      expect(member.statusCode).toBe(403);
      expect(problemOf(member).type).toBe(problemType("role-required"));

      expect((await merge({ ...paper, id: MISSING_ID }, { supplyId: a4.id })).statusCode).toBe(404);
      expect((await merge(paper, { supplyId: MISSING_ID })).statusCode).toBe(404);

      const renamed = await edited(paper, { name: "Copy paper" });
      const stale = await merge(paper, { supplyId: a4.id });
      expect(stale.statusCode).toBe(409);
      expect(problemOf(stale).type).toBe(problemType("stale-version"));

      expect((await merge(renamed, { supplyId: a4.id })).statusCode).toBe(200);
      // Merged already: there is no such Supply any more.
      expect(
        (await merge({ ...renamed, version: renamed.version + 1 }, { supplyId: a4.id })).statusCode,
      ).toBe(404);
    });
  });

  describe("lines across Suppliers", () => {
    const { entered } = contractHelpers(t);
    const linesOf = async (supplyId: string): Promise<SupplyLinePage> => {
      const res = await t.call("GET", `/supplies/${supplyId}/lines`);
      expect(res.statusCode).toBe(200);
      return supplyLinePageSchema.parse(res.json());
    };

    it("lists every supplier Contract line of a Supply, running ones first, cheapest first", async () => {
      const acme = await ownedCompany("Acme Supplies");
      const globex = await ownedCompany("Globex");
      const initech = await ownedCompany("Initech");
      const paper = await supply("Printer paper", "box");
      const toner = await supply("Toner", "piece");

      // The server's today is 2026-12-09.
      const ongoing = await entered(acme.id, {
        kind: "supplier",
        term: "ongoing",
        startDate: "2026-01-01",
        lines: [
          { supplyId: toner.id, quantity: 1, price: 3_999 },
          { supplyId: paper.id, quantity: 10, price: 450 },
        ],
      });
      const cheaper = await entered(globex.id, {
        kind: "supplier",
        term: "ongoing",
        startDate: "2026-06-01",
        lines: [{ supplyId: paper.id, quantity: 2.5, price: 420 }],
      });
      const runOut = await entered(initech.id, {
        kind: "supplier",
        term: "one-time",
        startDate: "2025-01-01",
        lines: [{ supplyId: paper.id, quantity: 100, price: 300 }],
      });
      const notYet = await entered(acme.id, {
        kind: "supplier",
        term: "ongoing",
        startDate: "2027-01-01",
        lines: [{ supplyId: paper.id, quantity: 1, price: 400 }],
      });

      const page = await linesOf(paper.id);
      expect(page.supply).toMatchObject({ id: paper.id, name: "Printer paper", unit: "box" });
      expect(page.currency).toBe("EUR");
      expect(page.total).toBe(4);
      expect(page.items).toEqual([
        {
          contract: {
            id: cheaper.id,
            term: "ongoing",
            startDate: "2026-06-01",
            endDate: null,
            runsUntil: null,
            running: true,
          },
          supplier: { id: globex.id, name: "Globex" },
          quantity: 2.5,
          price: 420,
          amount: 1_050,
        },
        {
          contract: {
            id: ongoing.id,
            term: "ongoing",
            startDate: "2026-01-01",
            endDate: null,
            runsUntil: null,
            running: true,
          },
          supplier: { id: acme.id, name: "Acme Supplies" },
          quantity: 10,
          price: 450,
          amount: 4_500,
        },
        {
          contract: {
            id: runOut.id,
            term: "one-time",
            startDate: "2025-01-01",
            endDate: null,
            runsUntil: "2025-12-31",
            running: false,
          },
          supplier: { id: initech.id, name: "Initech" },
          quantity: 100,
          price: 300,
          amount: 30_000,
        },
        {
          contract: {
            id: notYet.id,
            term: "ongoing",
            startDate: "2027-01-01",
            endDate: null,
            runsUntil: null,
            running: false,
          },
          supplier: { id: acme.id, name: "Acme Supplies" },
          quantity: 1,
          price: 400,
          amount: 400,
        },
      ]);

      const paged = await t.call("GET", `/supplies/${paper.id}/lines?limit=1&offset=1`);
      expect(
        supplyLinePageSchema.parse(paged.json()).items.map((line) => line.contract.id),
      ).toEqual([ongoing.id]);
      expect((await linesOf(toner.id)).items).toHaveLength(1);
    });

    it("leaves out archived Contracts", async () => {
      const acme = await ownedCompany("Acme Supplies");
      const paper = await supply("Printer paper");
      const kept = await entered(acme.id, {
        kind: "supplier",
        term: "ongoing",
        startDate: "2026-01-01",
        lines: [{ supplyId: paper.id, quantity: 1, price: 1 }],
      });
      const archivedOne = await entered(acme.id, {
        kind: "supplier",
        term: "ongoing",
        startDate: "2026-02-01",
        lines: [{ supplyId: paper.id, quantity: 2, price: 2 }],
      });
      const archived = await t.asAdmin(`/contracts/${archivedOne.id}/archive`, {
        version: archivedOne.version,
      });
      expect(archived.statusCode).toBe(204);

      const page = await linesOf(paper.id);
      expect(page.items.map((line) => line.contract.id)).toEqual([kept.id]);
      expect(page.total).toBe(1);
    });

    it("leaves out Contracts at archived Companies, and answers 404 for no Supply", async () => {
      const acme = await ownedCompany("Acme Supplies");
      const paper = await supply("Printer paper");
      await entered(acme.id, {
        kind: "supplier",
        term: "ongoing",
        startDate: "2026-01-01",
        lines: [{ supplyId: paper.id, quantity: 1, price: 1 }],
      });
      const archived = await t.asAdmin(`/companies/${acme.id}/archive`, { version: acme.version });
      expect(archived.statusCode).toBe(204);

      expect(await linesOf(paper.id)).toMatchObject({ items: [], total: 0 });
      expect((await t.call("GET", `/supplies/${MISSING_ID}/lines`)).statusCode).toBe(404);
    });
  });

  it("answer 404 for a missing Supply, and 409 for a stale version", async () => {
    const missing = await t.asAdmin(`/supplies/${MISSING_ID}`, { version: 1, unit: "x" }, "PATCH");
    expect(missing.statusCode).toBe(404);
    expect((await t.call("GET", `/supplies/${MISSING_ID}/history`)).statusCode).toBe(404);

    const paper = await supply("Printer paper");
    await edited(paper, { unit: "ream" });
    const stale = await edit(paper, { name: "Copy paper" });
    expect(stale.statusCode).toBe(409);
    expect(problemOf(stale).type).toBe(problemType("stale-version"));
  });
});
