import {
  productSchema,
  searchDropdownSchema,
  searchPageSchema,
  supplySchema,
  type Product,
  type SearchDropdown,
  type SearchKind,
  type SearchPage,
  type SearchResult,
  type Supply,
} from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { interactionsBed } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/** Search finds Products and Supplies (#100): from the Catalogue, open to every User. */
describe.runIf(url)("Search for Products and Supplies", () => {
  const t = interactionsBed(url ?? "");

  async function product(name: string, price = 100): Promise<Product> {
    const res = await t.asAdmin("/products", { name, price });
    expect(res.statusCode).toBe(201);
    return productSchema.parse(res.json());
  }

  async function supply(name: string, otherNames: string[] = []): Promise<Supply> {
    const res = await t.asAdmin("/supplies", { name, unit: "box" });
    expect(res.statusCode).toBe(201);
    const made = supplySchema.parse(res.json());
    return otherNames.length === 0 ? made : edited(made, { addNames: otherNames });
  }

  async function edited(made: Supply, body: object): Promise<Supply> {
    const res = await t.asAdmin(
      `/supplies/${made.id}`,
      { version: made.version, ...body },
      "PATCH",
    );
    expect(res.statusCode).toBe(200);
    return supplySchema.parse(res.json());
  }

  async function search(q: string): Promise<SearchDropdown> {
    const res = await t.call("GET", `/search?${new URLSearchParams({ q }).toString()}`);
    expect(res.statusCode).toBe(200);
    return searchDropdownSchema.parse(res.json());
  }

  /** The results of one kind a query finds, in the order the dropdown shows them. */
  async function found(kind: SearchKind, q: string): Promise<SearchResult[]> {
    const { groups } = await search(q);
    return groups.find((group) => group.kind === kind)?.results ?? [];
  }
  const titles = async (kind: SearchKind, q: string): Promise<string[]> =>
    (await found(kind, q)).map((result) => result.title);

  describe("Products", () => {
    it("are found by name, and by a typo in it, by every User", async () => {
      const licence = await product("Enterprise Licence");
      await product("Support");
      expect(await found("product", "licence")).toEqual([
        {
          kind: "product",
          id: licence.id,
          title: "Enterprise Licence",
          company: null,
          state: null,
        },
      ]);
      expect(await titles("product", "Enterprize")).toEqual(["Enterprise Licence"]);
      expect(await titles("product", "Sup")).toEqual(["Support"]);
    });

    it("are marked Retired once retired, after active ones of the same tier", async () => {
      const old = await product("Licence Basic");
      await product("Licence Plus");
      const res = await t.asAdmin(
        `/products/${old.id}`,
        { version: old.version, retired: true },
        "PATCH",
      );
      expect(res.statusCode).toBe(200);
      const results = await found("product", "licence");
      expect(results.map((r) => [r.title, r.state])).toEqual([
        ["Licence Plus", null],
        ["Licence Basic", "retired"],
      ]);
      // Retiring ranks within a tier only: an exact name still comes first.
      await product("Licence");
      expect(await titles("product", "licence")).toEqual([
        "Licence",
        "Licence Plus",
        "Licence Basic",
      ]);
    });

    it("are found by their new name once renamed", async () => {
      const licence = await product("Licence");
      const res = await t.asAdmin(
        `/products/${licence.id}`,
        { version: licence.version, name: "Subscription" },
        "PATCH",
      );
      expect(res.statusCode).toBe(200);
      expect(await titles("product", "licence")).toEqual([]);
      expect(await titles("product", "subscr")).toEqual(["Subscription"]);
    });
  });

  describe("Supplies", () => {
    it("are found by their primary name and by each other name, with a typo too", async () => {
      const paper = await supply("Printer paper", ["A4 paper", "Kopierpapier"]);
      await supply("Toner");
      const asFound = {
        kind: "supply",
        id: paper.id,
        title: "Printer paper",
        company: null,
        state: null,
      };
      for (const q of ["printer", "A4", "kopier", "Kopirpapier", "Printr paper"]) {
        expect(await found("supply", q), q).toEqual([asFound]);
      }
      expect(await titles("supply", "ton")).toEqual(["Toner"]);
    });

    it("rank by their best name: any one of them may be the query or start with it", async () => {
      await supply("Clips", ["Paper clips"]);
      await supply("Printer paper", ["Paper"]);
      await supply("Large paper");
      expect(await titles("supply", "paper")).toEqual(["Printer paper", "Clips", "Large paper"]);
      expect(await titles("supply", "paper cl")).toEqual(["Clips"]);
    });

    it("are found by the names they have now: added, removed or renamed", async () => {
      const paper = await supply("Printer paper", ["A4 paper"]);
      const tidied = await edited(paper, {
        name: "Copy paper",
        removeNames: ["A4 paper"],
        addNames: ["Letter paper"],
      });
      expect(tidied.name).toBe("Copy paper");
      expect(await titles("supply", "printer")).toEqual([]);
      expect(await titles("supply", "a4")).toEqual([]);
      expect(await titles("supply", "copy")).toEqual(["Copy paper"]);
      expect(await titles("supply", "letter")).toEqual(["Copy paper"]);

      // One of its other names made its primary name: the result is titled by it.
      await edited(tidied, { removeNames: ["Letter paper"], name: "Letter paper" });
      expect(await titles("supply", "copy")).toEqual([]);
      expect(await titles("supply", "letter")).toEqual(["Letter paper"]);
    });

    it("lead to the Supply another was merged into, never to the merged one", async () => {
      const paper = await supply("Printer paper", ["Kopierpapier"]);
      const a4 = await supply("A4 paper", ["DIN A4"]);
      const res = await t.asAdmin(`/supplies/${paper.id}/merge`, {
        version: paper.version,
        supplyId: a4.id,
      });
      expect(res.statusCode).toBe(200);
      for (const q of ["A4 paper", "din", "kopier", "printer"]) {
        expect(await found("supply", q), q).toEqual([
          { kind: "supply", id: paper.id, title: "Printer paper", company: null, state: null },
        ]);
      }
      const { groups } = await search("paper");
      expect(groups.find((group) => group.kind === "supply")?.total).toBe(1);
    });
  });

  describe("on the results page", () => {
    async function page(q: string, type: SearchKind, extra: object = {}): Promise<SearchPage> {
      const query = new URLSearchParams({ q, type, ...extra }).toString();
      const res = await t.call("GET", `/search?${query}`);
      expect(res.statusCode).toBe(200);
      return searchPageSchema.parse(res.json());
    }

    it("page through Supplies ranked by their best name, with Products' and Supplies' totals", async () => {
      await supply("Clips", ["Paper clips"]);
      await supply("Printer paper", ["Paper"]);
      await supply("Large paper");
      await product("Paper licence");

      const first = await page("paper", "supply", { limit: "2" });
      expect(first.items.map((r) => r.title)).toEqual(["Printer paper", "Clips"]);
      expect(first.total).toBe(3);
      expect(first.kinds).toEqual([
        { kind: "company", total: 0 },
        { kind: "contact-person", total: 0 },
        { kind: "deal", total: 0 },
        { kind: "contract", total: 0 },
        { kind: "follow-up", total: 0 },
        { kind: "interaction", total: 0 },
        { kind: "product", total: 1 },
        { kind: "supply", total: 3 },
        { kind: "user", total: 0 },
      ]);
      const rest = await page("paper", "supply", { limit: "2", offset: "2" });
      expect(rest.items.map((r) => r.title)).toEqual(["Large paper"]);

      const products = await page("paper", "product");
      expect(products.items).toEqual([
        expect.objectContaining({ kind: "product", title: "Paper licence", state: null }),
      ]);
    });
  });
});
