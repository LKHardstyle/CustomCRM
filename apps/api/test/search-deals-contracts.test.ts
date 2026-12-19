import {
  searchDropdownSchema,
  searchPageSchema,
  supplySchema,
  type Supply,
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
  const { product, editProduct, opened, edited: editedDeal, lost } = dealHelpers(t);
  const { ownedCompany, entered, edited: editedContract, end } = contractHelpers(t);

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

  async function supply(name: string, otherNames: string[] = []): Promise<Supply> {
    const res = await t.asAdmin("/supplies", { name, unit: "box" });
    expect(res.statusCode).toBe(201);
    const made = supplySchema.parse(res.json());
    if (otherNames.length === 0) return made;
    const named = await t.asAdmin(
      `/supplies/${made.id}`,
      { version: made.version, addNames: otherNames },
      "PATCH",
    );
    expect(named.statusCode).toBe(200);
    return supplySchema.parse(named.json());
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

    it("are found by their new title only, once edited", async () => {
      const globex = await ownedCompany("Globex");
      const support = await product("Support", 100);
      const renewal = await deal(globex.id, "Licence renewal", [support.id]);
      await editedDeal(renewal.id, { version: renewal.version, title: "Hosting upgrade" });
      expect(await titles("deal", "licence")).toEqual([]);
      expect(await titles("deal", "hosting")).toEqual(["Hosting upgrade"]);
      expect(await titles("deal", "Hostinq")).toEqual(["Hosting upgrade"]);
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

  describe("Contracts", () => {
    const PARTNERSHIP = {
      kind: "partnership",
      startDate: "2026-02-01",
      about: "Joint stand at the trade fair",
      accomplishes: "More visitors for both",
    };

    it("a partnership one is found by what it is about and accomplishes, by word prefix only", async () => {
      const globex = await ownedCompany("Globex");
      const partnership = await entered(globex.id, PARTNERSHIP);
      const asFound: SearchResult = {
        kind: "contract",
        id: partnership.id,
        title: "Partnership Contract",
        company: { id: globex.id, name: "Globex" },
        state: null,
        contractKind: "partnership",
        term: null,
        startDate: "2026-02-01",
        endDate: null,
      };
      for (const q of ["trade fair", "joint", "visit both"]) {
        expect(await found("contract", q), q).toEqual([asFound]);
      }
      // No typo in these texts, and no match inside a word.
      expect(await found("contract", "visitros")).toEqual([]);
      expect(await found("contract", "air")).toEqual([]);
    });

    it("a sales one is found by its Products' names, a supplier one by every name of its Supplies", async () => {
      const globex = await ownedCompany("Globex");
      const licence = await product("Enterprise Licence", 100);
      const paper = await supply("Printer paper", ["A4 paper"]);
      const sales = await entered(globex.id, {
        kind: "sales",
        term: "ongoing",
        startDate: "2026-03-01",
        lines: [{ productId: licence.id, quantity: 1 }],
      });
      const supplier = await entered(globex.id, {
        kind: "supplier",
        term: "one-time",
        startDate: "2026-04-01",
        lines: [{ supplyId: paper.id, quantity: 10, price: 450 }],
      });
      expect(await found("contract", "enterprise lic")).toEqual([
        {
          kind: "contract",
          id: sales.id,
          title: "Ongoing sales Contract",
          company: { id: globex.id, name: "Globex" },
          state: null,
          contractKind: "sales",
          term: "ongoing",
          startDate: "2026-03-01",
          endDate: null,
        },
      ]);
      for (const q of ["printer", "a4"]) {
        expect(
          (await found("contract", q)).map((r) => [r.id, r.title]),
          q,
        ).toEqual([[supplier.id, "One-time supplier Contract"]]);
      }
      expect(await found("contract", "Enterprize")).toEqual([]);
    });

    it("a partnership one is found by what it is about and accomplishes once edited, not as before", async () => {
      const globex = await ownedCompany("Globex");
      const partnership = await entered(globex.id, PARTNERSHIP);
      const ids = async (q: string): Promise<string[]> =>
        (await found("contract", q)).map((r) => r.id);

      const aboutEdited = await editedContract(partnership.id, {
        version: partnership.version,
        about: "Shared webinar series",
      });
      expect(await ids("trade fair")).toEqual([]);
      expect(await ids("webinar")).toEqual([partnership.id]);
      expect(await ids("visitors")).toEqual([partnership.id]);

      await editedContract(partnership.id, {
        version: aboutEdited.version,
        accomplishes: "Qualified leads",
      });
      expect(await ids("visitors")).toEqual([]);
      expect(await ids("qualified leads")).toEqual([partnership.id]);
      expect(await ids("webinar")).toEqual([partnership.id]);
    });

    it("are marked Ended once ended, after running ones of the same tier", async () => {
      const globex = await ownedCompany("Globex");
      const ended = await entered(globex.id, PARTNERSHIP);
      const running = await entered(globex.id, { ...PARTNERSHIP, startDate: "2026-03-01" });
      await end(ended.id, { version: 1, endDate: "2026-12-01" });
      expect((await found("contract", "trade")).map((r) => [r.id, r.state])).toEqual([
        [running.id, null],
        [ended.id, "ended"],
      ]);
    });

    it("carry their end date, also one still to come, which is marked Ended all the same", async () => {
      const globex = await ownedCompany("Globex");
      const past = await entered(globex.id, PARTNERSHIP);
      const future = await entered(globex.id, { ...PARTNERSHIP, startDate: "2026-03-01" });
      const running = await entered(globex.id, { ...PARTNERSHIP, startDate: "2026-04-01" });
      await end(past.id, { version: 1, endDate: "2026-12-01" });
      await end(future.id, { version: 1, endDate: "2027-01-31" });
      const shown = (await found("contract", "trade")).map((r) =>
        r.kind === "contract" ? [r.id, r.state, r.endDate] : [],
      );
      expect(shown).toEqual(
        expect.arrayContaining([
          [running.id, null, null],
          [past.id, "ended", "2026-12-01"],
          [future.id, "ended", "2027-01-31"],
        ]),
      );
      expect(shown).toHaveLength(3);
    });

    it("are found by the names their Supplies have after a merge", async () => {
      const globex = await ownedCompany("Globex");
      const acme = await ownedCompany("Acme");
      const paper = await supply("Printer paper");
      const copy = await supply("Copy paper", ["Kopierpapier"]);
      const fromGlobex = await entered(globex.id, {
        kind: "supplier",
        term: "ongoing",
        startDate: "2026-01-01",
        lines: [{ supplyId: paper.id, quantity: 1, price: 450 }],
      });
      const fromAcme = await entered(acme.id, {
        kind: "supplier",
        term: "ongoing",
        startDate: "2026-01-01",
        lines: [{ supplyId: copy.id, quantity: 1, price: 450 }],
      });
      expect((await found("contract", "kopier")).map((r) => r.id)).toEqual([fromAcme.id]);

      const res = await t.asAdmin(`/supplies/${paper.id}/merge`, {
        version: paper.version,
        supplyId: copy.id,
      });
      expect(res.statusCode, res.body).toBe(200);
      for (const q of ["kopier", "copy", "printer"]) {
        expect((await found("contract", q)).map((r) => r.id).sort(), q).toEqual(
          [fromGlobex.id, fromAcme.id].sort(),
        );
      }
    });

    it("are no longer found once archived, alone or with their Company, and again once restored", async () => {
      const globex = await ownedCompany("Globex");
      const partnership = await entered(globex.id, PARTNERSHIP);
      await ok(`/contracts/${partnership.id}/archive`, { version: 1 }, 204);
      expect(await found("contract", "trade")).toEqual([]);
      await ok(`/contracts/${partnership.id}/restore`, { version: 2 });
      expect((await found("contract", "trade")).map((r) => r.id)).toEqual([partnership.id]);

      await ok(`/companies/${globex.id}/archive`, { version: 1 }, 204);
      expect(await found("contract", "trade")).toEqual([]);
      await ok(`/companies/${globex.id}/restore`, { version: 2 });
      expect((await found("contract", "trade")).map((r) => r.id)).toEqual([partnership.id]);
    });
  });

  it("with include archived, an Owner finds their Company's archived Deals and Contracts, marked Archived and last", async () => {
    const globex = await ownedCompany("Globex");
    const support = await product("Support", 100);
    const gone = await deal(globex.id, "Licence old", [support.id]);
    await deal(globex.id, "Licence new", [support.id]);
    const partnership = await entered(globex.id, {
      kind: "partnership",
      startDate: "2026-02-01",
      about: "Licence partnership",
      accomplishes: "More visitors",
    });
    await ok(`/deals/${gone.id}/archive`, { version: 1 }, 204);
    await ok(`/contracts/${partnership.id}/archive`, { version: 1 }, 204);

    async function page(type: string) {
      const params = new URLSearchParams({ q: "licence", type, includeArchived: "true" });
      const res = await t.call("GET", `/search?${params.toString()}`);
      expect(res.statusCode).toBe(200);
      return searchPageSchema.parse(res.json());
    }
    expect((await page("deal")).items.map((r) => [r.title, r.state])).toEqual([
      ["Licence new", null],
      ["Licence old", "archived"],
    ]);
    expect((await page("contract")).items.map((r) => [r.id, r.state])).toEqual([
      [partnership.id, "archived"],
    ]);
  });
});
