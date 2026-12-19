import {
  searchDropdownSchema,
  type Deal,
  type SearchDropdown,
  type SearchKind,
  type SearchResult,
} from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * Search finds Deals and Contracts (#101): a Deal by its title and its Products' names, a Contract
 * by its partnership texts or its lines' Product or Supply names, those names joined when searching.
 * The server's today is 2026-12-09.
 */
describe.runIf(url)("Search for Deals and Contracts", () => {
  const t = interactionsBed(url ?? "");
  const { product, editProduct, opened, lost } = dealHelpers(t);
  const { ownedCompany } = contractHelpers(t);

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

  async function ok(path: string, body: object, status = 200): Promise<void> {
    const res = await t.call("POST", path, body);
    expect(res.statusCode, res.body).toBe(status);
  }

  /** Opens a Deal at the Company selling these Products, one each. */
  async function deal(companyId: string, title: string, productIds: string[]): Promise<Deal> {
    return opened(companyId, {
      title,
      expectedCloseDate: "2027-01-31",
      lines: productIds.map((productId) => ({ productId, quantity: 1 })),
    });
  }

  describe("Deals", () => {
    it("are found by title, and by a typo in it, with their Company", async () => {
      const globex = await ownedCompany("Globex");
      const support = await product("Support", 100);
      const renewal = await deal(globex.id, "Licence renewal", [support.id]);
      await deal(globex.id, "Consulting", [support.id]);
      const asFound: SearchResult = {
        kind: "deal",
        id: renewal.id,
        title: "Licence renewal",
        company: { id: globex.id, name: "Globex" },
        state: null,
      };
      for (const q of ["licence", "renew", "Renewl"]) {
        expect(await found("deal", q), q).toEqual([asFound]);
      }
    });

    it("are found by their Products' names, by word prefix only, below a Deal titled so", async () => {
      const globex = await ownedCompany("Globex");
      const licence = await product("Enterprise Licence", 100);
      const support = await product("Support", 100);
      await deal(globex.id, "Expansion", [support.id, licence.id]);
      await deal(globex.id, "Licence renewal", [support.id]);
      await deal(globex.id, "Consulting", [support.id]);
      expect(await titles("deal", "licence")).toEqual(["Licence renewal", "Expansion"]);
      expect(await titles("deal", "enterpr lic")).toEqual(["Expansion"]);
      // Words of the title and of a Product's name together.
      expect(await titles("deal", "expansion licence")).toEqual(["Expansion"]);
      // A Product's name never matches by typo.
      expect(await titles("deal", "Enterprize")).toEqual([]);
    });

    it("are marked Won or Lost, after open ones of the same tier, as soon as decided", async () => {
      const globex = await ownedCompany("Globex");
      const support = await product("Support", 100);
      const won = await deal(globex.id, "Licence A", [support.id]);
      const lostOne = await deal(globex.id, "Licence B", [support.id]);
      await deal(globex.id, "Licence C", [support.id]);
      await deal(globex.id, "Licence", [support.id]);
      await ok(`/deals/${won.id}/win`, { version: 1, term: "ongoing" });
      await lost(lostOne.id, { version: 1 });
      const results = await found("deal", "licence");
      expect(results.map((r) => [r.title, r.state])).toEqual([
        // An exact title still comes first: finished ranks within a tier only.
        ["Licence", null],
        ["Licence C", null],
        ["Licence A", "won"],
      ]);
      const { groups } = await search("licence");
      expect(groups.find((g) => g.kind === "deal")?.total).toBe(4);
    });

    it("are no longer found once archived, alone or with their Company, and again once restored", async () => {
      const globex = await ownedCompany("Globex");
      const support = await product("Support", 100);
      const alone = await deal(globex.id, "Licence alone", [support.id]);
      await deal(globex.id, "Licence along", [support.id]);
      await ok(`/deals/${alone.id}/archive`, { version: 1 }, 204);
      expect(await titles("deal", "licence")).toEqual(["Licence along"]);
      await ok(`/deals/${alone.id}/restore`, { version: 2 });
      expect(await titles("deal", "licence")).toEqual(["Licence alone", "Licence along"]);

      await ok(`/companies/${globex.id}/archive`, { version: 1 }, 204);
      expect(await titles("deal", "licence")).toEqual([]);
      await ok(`/companies/${globex.id}/restore`, { version: 2 });
      expect(await titles("deal", "licence")).toEqual(["Licence alone", "Licence along"]);
    });

    it("are found by their Products' new names, once renamed", async () => {
      const globex = await ownedCompany("Globex");
      const licence = await product("Licence", 100);
      await deal(globex.id, "Expansion", [licence.id]);
      await editProduct(licence.id, { version: licence.version, name: "Subscription" });
      expect(await titles("deal", "licence")).toEqual([]);
      expect(await titles("deal", "subscr")).toEqual(["Expansion"]);
    });
  });

  void titles;
});
