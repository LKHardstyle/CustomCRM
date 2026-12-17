import {
  companySchema,
  isProblem,
  problemSchema,
  type Company,
  type DevSignIn,
  type ProblemName,
  type User,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed, NOW } from "./interactions-bed.ts";
import { ADA, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const ADMIN: DevSignIn = { ...ADA, entraObjectId: "admin", role: "admin" };

/**
 * Winning a Deal (#86): only the Company's current Owners and Admins may; it creates a sales
 * Contract with the Deal's lines, prices and Discount, linked to the Deal, and makes the Company a
 * Customer. The server's today is 2026-12-09.
 */
describe.runIf(url)("Winning Deals", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague } = t;
  const { product, editProduct, opened, edit, edited, lose, lost, deal, history } = dealHelpers(t);
  const {
    company,
    companyHistory,
    contracts,
    entered,
    edited: editedContract,
  } = contractHelpers(t);

  async function as(user: DevSignIn): Promise<void> {
    t.cookies = await signIn(t.app, user);
  }

  /** A Company with these Owners, created by an Admin; Ada is signed in again afterwards. */
  async function companyOwnedBy(name: string, owners: readonly User[]): Promise<Company> {
    await as(ADMIN);
    const res = await call("POST", "/companies", { name, ownerIds: owners.map((u) => u.id) });
    expect(res.statusCode).toBe(201);
    await as(ADA);
    return companySchema.parse(res.json());
  }

  function expectProblem(res: LightMyRequestResponse, status: number, name: ProblemName): void {
    expect(res.statusCode).toBe(status);
    expect(isProblem(problemSchema.parse(res.json()), name)).toBe(true);
  }

  const win = (id: string, body: object) => call("POST", `/deals/${id}/win`, body);

  async function won(id: string, body: object) {
    const res = await win(id, body);
    expect(res.statusCode).toBe(200);
    return res;
  }

  async function openDeal(companyId: string, extra: object = {}) {
    const licence = await product(`Licence ${String(Math.random())}`, 49_900);
    return opened(companyId, {
      title: "Licences",
      expectedCloseDate: "2027-01-31",
      lines: [{ productId: licence.id, quantity: 2 }],
      ...extra,
    });
  }

  describe("the Contract", () => {
    it("an Owner wins it: the Deal is won, and a sales Contract with its lines starts today", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const licence = await product("Licence", 49_900);
      const support = await product("Support", 1_250);
      const opening = await opened(globex.id, {
        title: "Licences",
        expectedCloseDate: "2027-01-31",
        lines: [
          { productId: licence.id, quantity: 2 },
          { productId: support.id, quantity: 1.5 },
        ],
        discount: { kind: "percent", value: 10 },
      });

      await won(opening.id, { version: 1, term: "ongoing" });

      expect(await deal(opening.id)).toMatchObject({
        state: "won",
        stage: null,
        decided: { by: { id: t.ada.id }, at: NOW.toISOString() },
        version: 2,
      });
      const [contract] = (await contracts(globex.id)).items;
      expect(contract).toMatchObject({
        kind: "sales",
        term: "ongoing",
        startDate: "2026-12-09",
        endDate: null,
        runsUntil: null,
        running: true,
        deal: { id: opening.id, title: "Licences" },
        lines: [
          { product: { id: licence.id }, quantity: 2, price: 49_900, amount: 99_800 },
          { product: { id: support.id }, quantity: 1.5, price: 1_250, amount: 1_875 },
        ],
        discount: { kind: "percent", value: 10 },
        subtotal: 101_675,
        discountAmount: 10_168,
        total: 91_507,
        createdBy: { id: t.ada.id },
      });
    });

    it("a one-time Contract starting on the day asked for runs for the one-time period", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);

      await won(opening.id, { version: 1, term: "one-time", startDate: "2026-11-02" });

      const [contract] = (await contracts(globex.id)).items;
      expect(contract).toMatchObject({
        term: "one-time",
        startDate: "2026-11-02",
        runsUntil: "2027-11-01",
        running: true,
        deal: { id: opening.id },
      });
    });

    it("keeps the prices the lines have, however the Products were repriced or retired since", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const licence = await product("Licence", 49_900);
      const opening = await opened(globex.id, {
        title: "Licences",
        expectedCloseDate: "2027-01-31",
        lines: [{ productId: licence.id, quantity: 1 }],
        discount: { kind: "amount", value: 900 },
      });
      await editProduct(licence.id, { version: licence.version, price: 59_900 });
      await editProduct(licence.id, { version: licence.version + 1, retired: true });

      await won(opening.id, { version: 1, term: "ongoing" });

      const [contract] = (await contracts(globex.id)).items;
      expect(contract).toMatchObject({
        lines: [{ product: { id: licence.id, retired: true }, quantity: 1, price: 49_900 }],
        discount: { kind: "amount", value: 900 },
        total: 49_000,
      });
    });

    it("takes only the lines left after the others were removed", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const licence = await product("Licence", 49_900);
      const support = await product("Support", 1_250);
      const opening = await opened(globex.id, {
        title: "Licences",
        expectedCloseDate: "2027-01-31",
        lines: [
          { productId: licence.id, quantity: 2 },
          { productId: support.id, quantity: 1 },
        ],
      });
      await edited(opening.id, { version: 1, lines: [{ productId: licence.id, quantity: 2 }] });

      await won(opening.id, { version: 2, term: "ongoing" });

      const [contract] = (await contracts(globex.id)).items;
      expect(contract?.lines.map((line) => ("product" in line ? line.product.id : ""))).toEqual([
        licence.id,
      ]);
    });

    it("refuses a term that isn't ongoing or one-time, and a start date that isn't a day", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);

      const res = await win(opening.id, { version: 1, term: "forever", startDate: "soon" });

      expect(res.statusCode).toBe(400);
      expect(t.invalidPaths(res)).toEqual(["/startDate", "/term"]);
      expect((await deal(opening.id)).state).toBe("open");
      expect((await contracts(globex.id)).items).toEqual([]);
    });

    it("History lists the win on the Deal and the Contract's creation, by the User who won it", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);

      await won(opening.id, { version: 1, term: "ongoing" });

      const [latest] = (await history(opening.id)).items;
      expect(latest).toMatchObject({
        kind: "edited",
        author: { id: t.ada.id },
        changes: [
          { field: "state", old: "open", new: "won" },
          { field: "stage", old: "Qualified", new: null },
        ],
      });
      const [contract] = (await contracts(globex.id)).items;
      const res = await call("GET", `/contracts/${contract?.id ?? ""}/history`);
      expect(res.json()).toMatchObject({
        items: [{ kind: "created", author: { id: t.ada.id } }],
        total: 1,
      });
    });
  });

  describe("who may", () => {
    it("an Admin wins a Deal at any Company", async () => {
      const globex = await t.createCompany();
      const opening = await openDeal(globex.id);
      await as(ADMIN);

      await won(opening.id, { version: 1, term: "ongoing" });

      expect((await deal(opening.id)).state).toBe("won");
    });

    it("a Member who isn't an Owner is refused with its own problem, and no Contract is made", async () => {
      const ben = await colleague();
      const globex = await companyOwnedBy("Globex", [ben]);
      const opening = await openDeal(globex.id);

      expectProblem(
        await win(opening.id, { version: 1, term: "ongoing" }),
        403,
        "cannot-decide-deal",
      );
      expect((await deal(opening.id)).state).toBe("open");
      expect((await contracts(globex.id)).items).toEqual([]);
    });
  });

  describe("a won Deal stays as it was", () => {
    it("can't be edited, won again or lost, and a lost one can't be won", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const winning = await openDeal(globex.id);
      const losing = await openDeal(globex.id);
      await won(winning.id, { version: 1, term: "ongoing" });
      await lost(losing.id, { version: 1 });

      expectProblem(await edit(winning.id, { version: 2, title: "Again" }), 409, "deal-decided");
      expectProblem(await win(winning.id, { version: 2, term: "ongoing" }), 409, "deal-decided");
      expectProblem(await lose(winning.id, { version: 2 }), 409, "deal-decided");
      expectProblem(await win(losing.id, { version: 2, term: "ongoing" }), 409, "deal-decided");
      expect((await contracts(globex.id)).total).toBe(1);
    });

    it("a stale version is refused", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);
      await edit(opening.id, { version: 1, title: "Edited" });

      expectProblem(await win(opening.id, { version: 1, term: "ongoing" }), 409, "stale-version");
      expect((await contracts(globex.id)).items).toEqual([]);
    });

    it("a Deal at an archived Company, or no Deal at all, is not found", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);
      await as(ADMIN);
      const res = await call("POST", `/companies/${globex.id}/archive`, { version: 1 });
      expect(res.statusCode).toBe(204);

      expectProblem(await win(opening.id, { version: 1, term: "ongoing" }), 404, "not-found");
      expectProblem(
        await win("00000000-0000-4000-8000-000000000000", { version: 1, term: "ongoing" }),
        404,
        "not-found",
      );
    });
  });

  describe("the pipeline", () => {
    it("a won Deal leaves the pipeline and appears among the won and lost ones", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);

      await won(opening.id, { version: 1, term: "ongoing" });

      const open = await call("GET", "/deals");
      expect(open.json()).toMatchObject({ items: [], total: 0 });
      const decided = await call("GET", "/deals?state=won&state=lost");
      expect(decided.json()).toMatchObject({
        items: [{ id: opening.id, state: "won" }],
        total: 1,
      });
    });
  });

  describe("Relationships", () => {
    it("makes a Prospect a Customer, naming the Deal as the cause", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);
      expect((await company(globex.id)).relationships).toEqual(["prospect"]);

      await won(opening.id, { version: 1, term: "ongoing" });

      expect((await company(globex.id)).relationships).toEqual(["customer"]);
      const [latest] = await companyHistory(globex.id);
      expect(latest).toMatchObject({
        kind: "edited",
        author: { id: t.ada.id },
        changes: [
          { field: "relationships", old: "prospect", new: null },
          { field: "relationships", old: null, new: "customer" },
        ],
        cause: { kind: "deal", id: opening.id },
      });
    });

    it("makes a Former customer with an open Deal a Customer, naming the Deal as the cause", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const licence = await product("Old licence", 10_000);
      const old = await entered(globex.id, {
        kind: "sales",
        term: "ongoing",
        startDate: "2025-01-01",
        lines: [{ productId: licence.id, quantity: 1 }],
      });
      await editedContract(old.id, { version: old.version, lines: [] });
      const winBack = await openDeal(globex.id);
      expect((await company(globex.id)).relationships).toEqual(["former-customer"]);

      await won(winBack.id, { version: 1, term: "ongoing" });

      expect((await company(globex.id)).relationships).toEqual(["customer"]);
      const [latest] = await companyHistory(globex.id);
      expect(latest).toMatchObject({
        changes: [
          { field: "relationships", old: "former-customer", new: null },
          { field: "relationships", old: null, new: "customer" },
        ],
        cause: { kind: "deal", id: winBack.id },
      });
    });

    it("a Contract starting later leaves a Prospect with no sales Relationship until that day", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);

      await won(opening.id, { version: 1, term: "ongoing", startDate: "2027-01-01" });

      expect((await company(globex.id)).relationships).toEqual([]);
      const [contract] = (await contracts(globex.id)).items;
      expect(contract?.running).toBe(false);
    });
  });
});
