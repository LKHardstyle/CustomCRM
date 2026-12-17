import {
  companySchema,
  historyPageSchema,
  isProblem,
  problemSchema,
  type Company,
  type DevSignIn,
  type ProblemName,
  type User,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed, NOW } from "./interactions-bed.ts";
import { ADA, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const ADMIN: DevSignIn = { ...ADA, entraObjectId: "admin", role: "admin" };

/**
 * Losing a Deal (#84): only the Company's current Owners and Admins may, a lost Deal can't be
 * changed or decided again, and a Prospect whose last open Deal is lost is no longer one.
 */
describe.runIf(url)("Losing Deals", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague } = t;
  const { product, stages, opened, edit, lose, lost, deal, history } = dealHelpers(t);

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

  async function company(id: string): Promise<Company> {
    const res = await call("GET", `/companies/${id}`);
    expect(res.statusCode).toBe(200);
    return companySchema.parse(res.json());
  }

  async function companyHistory(id: string) {
    const res = await call("GET", `/companies/${id}/history`);
    expect(res.statusCode).toBe(200);
    return historyPageSchema.parse(res.json()).items;
  }

  function expectProblem(res: LightMyRequestResponse, status: number, name: ProblemName): void {
    expect(res.statusCode).toBe(status);
    expect(isProblem(problemSchema.parse(res.json()), name)).toBe(true);
  }

  async function openDeal(companyId: string, title = "Licences") {
    const licence = await product(`Licence ${String(Math.random())}`, 49_900);
    return opened(companyId, {
      title,
      expectedCloseDate: "2027-01-31",
      lines: [{ productId: licence.id, quantity: 1 }],
    });
  }

  describe("who may", () => {
    it("an Owner of the Company loses it: it leaves its Stage, saying who decided and when", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);

      const after = await lost(opening.id, { version: 1 });

      expect(after).toMatchObject({
        state: "lost",
        stage: null,
        decided: { by: { id: t.ada.id, displayName: t.ada.displayName }, at: NOW.toISOString() },
        version: 2,
      });
      expect(await deal(opening.id)).toEqual(after);
    });

    it("an Admin loses a Deal at any Company", async () => {
      const globex = await t.createCompany();
      const opening = await openDeal(globex.id);
      await as(ADMIN);

      const after = await lost(opening.id, { version: 1 });

      expect(after.state).toBe("lost");
    });

    it("a Member who isn't an Owner is refused with its own problem, even on their own Deal", async () => {
      const ben = await colleague();
      const globex = await companyOwnedBy("Globex", [ben]);
      const opening = await openDeal(globex.id);

      expectProblem(await lose(opening.id, { version: 1 }), 403, "cannot-decide-deal");
      expect((await deal(opening.id)).state).toBe("open");
    });

    it("a former Owner is refused", async () => {
      const ben = await colleague();
      const globex = await companyOwnedBy("Globex", [t.ada, ben]);
      const opening = await openDeal(globex.id);
      await as(ADMIN);
      const res = await call("PATCH", `/companies/${globex.id}`, {
        version: globex.version,
        ownerIds: [ben.id],
      });
      expect(res.statusCode).toBe(200);
      await as(ADA);

      expectProblem(await lose(opening.id, { version: 1 }), 403, "cannot-decide-deal");
    });
  });

  describe("a lost Deal stays as it was", () => {
    it("can't be edited, moved or lost again", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);
      await lost(opening.id, { version: 1 });
      const [first] = await stages();

      expectProblem(await edit(opening.id, { version: 2, title: "Again" }), 409, "deal-decided");
      expectProblem(
        await edit(opening.id, { version: 2, stageId: first?.id }),
        409,
        "deal-decided",
      );
      expectProblem(await lose(opening.id, { version: 2 }), 409, "deal-decided");
      expect((await deal(opening.id)).version).toBe(2);
    });

    it("a stale version is refused", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);
      await edit(opening.id, { version: 1, title: "Edited" });

      expectProblem(await lose(opening.id, { version: 1 }), 409, "stale-version");
    });

    it("a Deal at an archived Company, or no Deal at all, is not found", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);
      await as(ADMIN);
      const res = await call("POST", `/companies/${globex.id}/archive`, { version: 1 });
      expect(res.statusCode).toBe(204);

      expectProblem(await lose(opening.id, { version: 1 }), 404, "not-found");
      expectProblem(
        await lose("00000000-0000-4000-8000-000000000000", { version: 1 }),
        404,
        "not-found",
      );
    });

    it("History lists the loss by the User who lost it", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);

      await lost(opening.id, { version: 1 });

      const [latest] = (await history(opening.id)).items;
      expect(latest).toMatchObject({
        kind: "edited",
        author: { id: t.ada.id },
        changes: [
          { field: "state", old: "open", new: "lost" },
          { field: "stage", old: "Qualified", new: null },
        ],
      });
    });
  });

  describe("Relationships", () => {
    it("a Prospect whose only open Deal is lost has no sales Relationship, naming the Deal", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const opening = await openDeal(globex.id);
      expect((await company(globex.id)).relationships).toEqual(["prospect"]);

      await lost(opening.id, { version: 1 });

      expect((await company(globex.id)).relationships).toEqual([]);
      const [latest] = await companyHistory(globex.id);
      expect(latest).toMatchObject({
        kind: "edited",
        author: { id: t.ada.id },
        changes: [{ field: "relationships", old: "prospect", new: null }],
        cause: { kind: "deal", id: opening.id },
      });
    });

    it("a Prospect with a second open Deal stays one", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const first = await openDeal(globex.id, "First");
      await openDeal(globex.id, "Second");
      const before = await companyHistory(globex.id);

      await lost(first.id, { version: 1 });

      expect((await company(globex.id)).relationships).toEqual(["prospect"]);
      expect(await companyHistory(globex.id)).toEqual(before);
    });

    it("keeps the other groups set by hand", async () => {
      await as(ADMIN);
      const res = await call("POST", "/companies", {
        name: "Globex",
        relationships: ["supplier", "partner"],
      });
      expect(res.statusCode).toBe(201);
      const globex = companySchema.parse(res.json());
      const opening = await openDeal(globex.id);

      await lost(opening.id, { version: 1 });

      const after = await company(globex.id);
      expect(after.relationships).toEqual(["partner", "supplier"]);
      expect(after.relationshipsSetByHand).toEqual(["partner", "supplier"]);
    });
  });
});
