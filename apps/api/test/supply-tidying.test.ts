import {
  historyPageSchema,
  isProblem,
  problemSchema,
  problemType,
  supplyPageSchema,
  supplySchema,
  type HistoryChange,
  type Supply,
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
