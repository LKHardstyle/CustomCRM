import {
  isProblem,
  problemSchema,
  problemType,
  supplyPageSchema,
  supplySchema,
  type Supply,
} from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { interactionsBed, MISSING_ID } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * Supplies (#87): what the Team buys, each with a primary name, other names and a unit. Owners of
 * any Company and Admins add them, and other names to them; any User finds one by any name.
 */
describe.runIf(url)("Supplies", () => {
  const t = interactionsBed(url ?? "");
  const { ownedCompany } = contractHelpers(t);

  const added = async (body: object): Promise<Supply> => {
    const res = await t.call("POST", "/supplies", body);
    expect(res.statusCode).toBe(201);
    return supplySchema.parse(res.json());
  };
  const named = async (supply: Supply, names: string[]): Promise<Supply> => {
    const res = await t.call("PATCH", `/supplies/${supply.id}`, {
      version: supply.version,
      addNames: names,
    });
    expect(res.statusCode).toBe(200);
    return supplySchema.parse(res.json());
  };
  const found = async (search: string): Promise<string[]> => {
    const res = await t.call("GET", `/supplies?search=${encodeURIComponent(search)}`);
    expect(res.statusCode).toBe(200);
    return supplyPageSchema.parse(res.json()).items.map((supply) => supply.name);
  };

  it("are added by an Owner, with another name, and found by each of their names", async () => {
    await ownedCompany();
    const paper = await added({ name: "  Printer paper ", unit: " box " });
    expect(paper).toMatchObject({ name: "Printer paper", otherNames: [], unit: "box" });
    await added({ name: "Toner", unit: "piece" });

    const renamed = await named(paper, [" A4 paper "]);
    expect(renamed).toMatchObject({ name: "Printer paper", otherNames: ["A4 paper"] });
    expect(renamed.version).toBe(paper.version + 1);

    expect(await found("printer")).toEqual(["Printer paper"]);
    expect(await found("a4")).toEqual(["Printer paper"]);
    expect(await found("TONER")).toEqual(["Toner"]);
    expect(await found("")).toEqual(["Printer paper", "Toner"]);
    expect(await found("stapler")).toEqual([]);
  });

  it("are added by an Admin who owns no Company", async () => {
    const res = await t.asAdmin("/supplies", { name: "Toner", unit: "piece" });
    expect(res.statusCode).toBe(201);
  });

  it("can't be added, or given a name, by a Member who owns no Company", async () => {
    const res = await t.call("POST", "/supplies", { name: "Toner", unit: "piece" });
    expect(res.statusCode).toBe(403);
    expect(problemSchema.parse(res.json()).type).toBe(problemType("role-required"));

    const toner = supplySchema.parse(
      (await t.asAdmin("/supplies", { name: "Toner", unit: "piece" })).json(),
    );
    const naming = await t.call("PATCH", `/supplies/${toner.id}`, {
      version: toner.version,
      addNames: ["Ink"],
    });
    expect(naming.statusCode).toBe(403);
  });

  it("refuses a name another Supply has, in any case or spacing, naming that Supply", async () => {
    await ownedCompany();
    const paper = await added({ name: "Printer paper", unit: "box" });
    await named(paper, ["A4 paper"]);
    const toner = await added({ name: "Toner", unit: "piece" });

    for (const name of ["printer PAPER", "  a4 Paper  "]) {
      const res = await t.call("POST", "/supplies", { name, unit: "box" });
      expect(res.statusCode).toBe(409);
      const problem = problemSchema.parse(res.json());
      expect(isProblem(problem, "duplicate") && problem.errors).toEqual([
        { path: "/name", message: `${name.trim()} is already a name of Printer paper.` },
      ]);
    }

    const res = await t.call("PATCH", `/supplies/${toner.id}`, {
      version: toner.version,
      addNames: ["Ink", "A4 PAPER"],
    });
    expect(res.statusCode).toBe(409);
    const problem = problemSchema.parse(res.json());
    expect(isProblem(problem, "duplicate") && problem.errors).toEqual([
      { path: "/addNames/1", message: "A4 PAPER is already a name of Printer paper." },
    ]);
    // Nothing was added.
    expect(await found("ink")).toEqual([]);
  });

  it("refuses the same name twice in one request, and a name a Supply already has", async () => {
    await ownedCompany();
    const paper = await added({ name: "Printer paper", unit: "box" });

    const twice = await t.call("PATCH", `/supplies/${paper.id}`, {
      version: paper.version,
      addNames: ["A4 paper", "a4 paper "],
    });
    expect(twice.statusCode).toBe(400);
    expect(t.invalidPaths(twice)).toEqual(["/addNames/1"]);

    const own = await t.call("PATCH", `/supplies/${paper.id}`, {
      version: paper.version,
      addNames: ["PRINTER paper"],
    });
    expect(own.statusCode).toBe(409);
  });

  it("answers 404 for a missing Supply and 409 for a stale version", async () => {
    await ownedCompany();
    const res = await t.call("PATCH", `/supplies/${MISSING_ID}`, { version: 1, addNames: ["X"] });
    expect(res.statusCode).toBe(404);

    const paper = await added({ name: "Printer paper", unit: "box" });
    await named(paper, ["A4 paper"]);
    const stale = await t.call("PATCH", `/supplies/${paper.id}`, {
      version: paper.version,
      addNames: ["Copy paper"],
    });
    expect(stale.statusCode).toBe(409);
    expect(problemSchema.parse(stale.json()).type).toBe(problemType("stale-version"));
  });

  it("need a name and a unit", async () => {
    await ownedCompany();
    const res = await t.call("POST", "/supplies", { name: " ", unit: "" });
    expect(res.statusCode).toBe(400);
    expect(t.invalidPaths(res).sort()).toEqual(["/name", "/unit"]);
  });
});
