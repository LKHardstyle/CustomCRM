import {
  historyPageSchema,
  archivedDealPageSchema,
  companySchema,
  dealSchema,
  isProblem,
  problemSchema,
  type ArchivedDealPage,
  type Company,
  type Deal,
  type DevSignIn,
  type ProblemName,
  type User,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { BEN, interactionsBed } from "./interactions-bed.ts";
import { ADA, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const ADMIN: DevSignIn = { ...ADA, entraObjectId: "admin", role: "admin" };

/**
 * Archiving and restoring Deals (#92): by Owners and Admins, on their own or along with their
 * Company. One archived on its own stops counting for the Relationships; one archived along with
 * its Company counts as before.
 */
describe.runIf(url)("Archiving and restoring Deals", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague } = t;
  const { product, opened, edit, lost, deal, deals, history } = dealHelpers(t);
  const { company, companyHistory } = contractHelpers(t);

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

  async function openDeal(companyId: string, title = "Licences"): Promise<Deal> {
    const offered = await product(`Licence ${String(Math.random())}`, 10_000);
    return opened(companyId, {
      title,
      expectedCloseDate: "2027-01-31",
      lines: [{ productId: offered.id, quantity: 1 }],
    });
  }

  const archive = (id: string, body: object): Promise<LightMyRequestResponse> =>
    call("POST", `/deals/${id}/archive`, body);
  const restore = (id: string, body: object): Promise<LightMyRequestResponse> =>
    call("POST", `/deals/${id}/restore`, body);

  async function archived(id: string, body: object): Promise<void> {
    expect((await archive(id, body)).statusCode).toBe(204);
  }

  async function restored(id: string, body: object): Promise<Deal> {
    const res = await restore(id, body);
    expect(res.statusCode).toBe(200);
    return dealSchema.parse(res.json());
  }

  function expectProblem(res: LightMyRequestResponse, status: number, name: ProblemName): void {
    expect(res.statusCode).toBe(status);
    expect(isProblem(problemSchema.parse(res.json()), name)).toBe(true);
  }

  async function archivedList(path = "/archived/deals"): Promise<ArchivedDealPage> {
    const res = await call("GET", path);
    expect(res.statusCode).toBe(200);
    return archivedDealPageSchema.parse(res.json());
  }

  describe("who may", () => {
    it("an Owner archives and restores their Company's Deal, with a new version each time", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      const theDeal = await openDeal(globex.id);

      await as(BEN);
      await archived(theDeal.id, { version: 1 });
      const back = await restored(theDeal.id, { version: 2 });
      expect({ ...back, updatedAt: theDeal.updatedAt }).toEqual({ ...theDeal, version: 3 });
    });

    it("a Member who isn't an Owner may not, even as one of its Users", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      const theDeal = await openDeal(globex.id);

      expectProblem(await archive(theDeal.id, { version: 1 }), 403, "role-required");
      await as(ADMIN);
      await archived(theDeal.id, { version: 1 });
      await as(ADA);
      expectProblem(await restore(theDeal.id, { version: 2 }), 403, "role-required");
    });
  });

  describe("on its own", () => {
    it("is named as archived where its Company's History gives it as a cause", async () => {
      const globex = await t.createCompany();
      const theDeal = await openDeal(globex.id);
      const causes = async () =>
        historyPageSchema.parse((await call("GET", `/companies/${globex.id}/history`)).json())
          .causes.deals;
      expect(await causes()).toEqual({ [theDeal.id]: { title: "Licences", archived: false } });

      await as(ADMIN);
      await archived(theDeal.id, { version: 1 });

      expect(await causes()).toEqual({ [theDeal.id]: { title: "Licences", archived: true } });
    });

    it("refuses a stale version, and writes the Note in its History", async () => {
      const globex = await t.createCompany();
      const theDeal = await openDeal(globex.id);
      await as(ADMIN);

      expectProblem(await archive(theDeal.id, { version: 2 }), 409, "stale-version");
      await archived(theDeal.id, { version: 1, note: "  Opened by mistake.  " });
      expectProblem(await restore(theDeal.id, { version: 1 }), 409, "stale-version");
      await restored(theDeal.id, { version: 2, note: "It was real after all." });

      const { items } = await history(theDeal.id);
      expect(
        items.map(({ kind, note, alongWithCompany }) => ({ kind, note, alongWithCompany })),
      ).toEqual([
        { kind: "restored", note: "It was real after all.", alongWithCompany: null },
        { kind: "archived", note: "Opened by mistake.", alongWithCompany: null },
        expect.objectContaining({ kind: "created" }),
      ]);
    });

    it("vanishes from the Company's Deals and the pipeline, and can't be edited or lost", async () => {
      const globex = await t.createCompany();
      const gone = await openDeal(globex.id, "Gone");
      const kept = await openDeal(globex.id, "Kept");
      await as(ADMIN);
      await archived(gone.id, { version: 1 });
      await as(ADA);

      expect((await deals(globex.id)).items.map((d) => d.id)).toEqual([kept.id]);
      const pipeline = await call("GET", "/deals");
      expect(pipeline.json<{ items: Deal[]; total: number }>().items.map((d) => d.id)).toEqual([
        kept.id,
      ]);
      expect(pipeline.json<{ total: number }>().total).toBe(1);
      expectProblem(await edit(gone.id, { version: 2, title: "Again" }), 404, "not-found");
      await as(ADMIN);
      expectProblem(await call("POST", `/deals/${gone.id}/lose`, { version: 2 }), 404, "not-found");
      expectProblem(await archive(gone.id, { version: 2 }), 404, "not-found");
      expectProblem(await restore(kept.id, { version: 1 }), 404, "not-found");
    });

    it("is read with its History by Admins and Owners, and is 404 to other Members", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      const theDeal = await openDeal(globex.id);
      await as(BEN);
      await archived(theDeal.id, { version: 1 });

      const paths = [`/deals/${theDeal.id}`, `/deals/${theDeal.id}/history`];
      for (const user of [BEN, ADMIN]) {
        await as(user);
        for (const path of paths) expect((await call("GET", path)).statusCode).toBe(200);
      }
      await as(ADA);
      for (const path of paths) expectProblem(await call("GET", path), 404, "not-found");
    });

    it("archives and restores a lost Deal, which stays lost", async () => {
      const globex = await t.createCompany();
      const theDeal = await openDeal(globex.id);
      await as(ADMIN);
      await lost(theDeal.id, { version: 1 });

      await archived(theDeal.id, { version: 2 });
      const back = await restored(theDeal.id, { version: 3 });
      expect(back).toMatchObject({ state: "lost", version: 4 });
    });

    it("archives and restores a won Deal, which stays won, and leaves its Contract counting", async () => {
      const globex = await t.createCompany();
      const theDeal = await openDeal(globex.id);
      await as(ADMIN);
      const win = await call("POST", `/deals/${theDeal.id}/win`, { version: 1, term: "ongoing" });
      expect(win.statusCode).toBe(200);
      expect((await company(globex.id)).relationships).toEqual(["customer"]);

      await archived(theDeal.id, { version: 2 });
      expect((await company(globex.id)).relationships).toEqual(["customer"]);
      const back = await restored(theDeal.id, { version: 3 });
      expect(back).toMatchObject({ state: "won", version: 4 });
    });

    it("makes a Prospect whose only open Deal it was have no sales Relationship, and restoring it makes it a Prospect again, naming the Deal", async () => {
      const globex = await t.createCompany();
      const theDeal = await openDeal(globex.id);
      expect((await company(globex.id)).relationships).toEqual(["prospect"]);
      await as(ADMIN);

      await archived(theDeal.id, { version: 1 });
      expect((await company(globex.id)).relationships).toEqual([]);
      const [archivedEntry] = await companyHistory(globex.id);
      expect(archivedEntry).toMatchObject({
        kind: "edited",
        changes: [{ field: "relationships", old: "prospect", new: null }],
        cause: { kind: "deal", id: theDeal.id },
      });

      await restored(theDeal.id, { version: 2 });
      expect((await company(globex.id)).relationships).toEqual(["prospect"]);
      const [restoredEntry] = await companyHistory(globex.id);
      expect(restoredEntry).toMatchObject({
        changes: [{ field: "relationships", old: null, new: "prospect" }],
        cause: { kind: "deal", id: theDeal.id },
      });
    });
  });

  describe("along with its Company", () => {
    it("archives them all, restoring it brings back only those, and the Relationships stay", async () => {
      const globex = await t.createCompany();
      const along = await openDeal(globex.id, "Along");
      const alone = await openDeal(globex.id, "Alone");
      await as(ADMIN);
      await archived(alone.id, { version: 1 });
      expect((await company(globex.id)).relationships).toEqual(["prospect"]);

      const archiveCompany = await call("POST", `/companies/${globex.id}/archive`, {
        version: 1,
        note: "Closed down",
      });
      expect(archiveCompany.statusCode).toBe(204);
      const [entry] = (await history(along.id)).items;
      expect(entry).toMatchObject({
        kind: "archived",
        note: "Closed down",
        alongWithCompany: { companyId: globex.id },
      });
      for (const version of [2, 99]) {
        const res = await restore(along.id, { version });
        expectProblem(res, 409, "company-archived");
        expect(problemSchema.parse(res.json()).detail).toBe(
          "Globex is archived. Restore Globex first, then this Deal.",
        );
      }

      const restoreCompany = await call("POST", `/companies/${globex.id}/restore`, { version: 2 });
      expect(restoreCompany.statusCode).toBe(200);
      expect(companySchema.parse(restoreCompany.json()).relationships).toEqual(["prospect"]);
      expect((await deals(globex.id)).items.map((d) => d.id)).toEqual([along.id]);
      expect((await history(along.id)).items[0]).toMatchObject({
        kind: "restored",
        alongWithCompany: { companyId: globex.id },
      });
      expect((await deal(alone.id)).version).toBe(2);
      expect(
        (await companyHistory(globex.id)).filter((e) =>
          e.changes.some((c) => c.field === "relationships"),
        ),
      ).toHaveLength(1);
    });
  });

  describe("the Archived view", () => {
    it("lists them most recently archived first, filtered to the Owner's Companies", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      const initech = await companyOwnedBy("Initech", []);
      const first = await openDeal(globex.id, "First");
      const second = await openDeal(initech.id, "Second");
      await openDeal(globex.id, "Active");
      await as(ADMIN);
      await archived(first.id, { version: 1 });
      await archived(second.id, { version: 1 });

      const all = await archivedList();
      expect(all.items.map((d) => d.id)).toEqual([second.id, first.id]);
      expect(all.total).toBe(2);
      expect(all.items[1]).toMatchObject({
        title: "First",
        company: { id: globex.id, name: "Globex", archived: false },
        archivedAlongWithCompany: false,
      });
      const paged = await archivedList("/archived/deals?limit=1&offset=1");
      expect(paged.items.map((d) => d.id)).toEqual([first.id]);

      await as(BEN);
      expect((await archivedList()).items.map((d) => d.id)).toEqual([first.id]);
      await as(ADA);
      expect(await archivedList()).toEqual({ items: [], total: 0 });
    });

    it("shows which went along with their Company", async () => {
      const globex = await t.createCompany();
      const theDeal = await openDeal(globex.id);
      await as(ADMIN);
      expect(
        (await call("POST", `/companies/${globex.id}/archive`, { version: 1 })).statusCode,
      ).toBe(204);

      const { items } = await archivedList();
      expect(items).toEqual([
        expect.objectContaining({
          id: theDeal.id,
          archivedAlongWithCompany: true,
          company: { id: globex.id, name: "Globex", archived: true },
        }),
      ]);
    });
  });
});
