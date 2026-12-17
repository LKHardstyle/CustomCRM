import {
  archivedContractPageSchema,
  companySchema,
  contractSchema,
  historyPageSchema,
  isProblem,
  problemSchema,
  supplySchema,
  type ArchivedContractPage,
  type Company,
  type Contract,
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
 * Archiving and restoring Contracts (#92): by Owners and Admins, on their own or along with their
 * Company. One archived on its own stops counting for the Relationships; one archived along with
 * its Company counts as before. The server's today is 2026-12-09.
 */
describe.runIf(url)("Archiving and restoring Contracts", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague } = t;
  const { product } = dealHelpers(t);
  const { ownedCompany, company, companyHistory, entered, edited, contracts, history } =
    contractHelpers(t);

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

  async function sale(companyId: string, startDate = "2026-01-01"): Promise<Contract> {
    const licence = await product(`Licence ${String(Math.random())}`, 49_900);
    return entered(companyId, {
      kind: "sales",
      term: "ongoing",
      startDate,
      lines: [{ productId: licence.id, quantity: 1 }],
    });
  }

  async function supply(companyId: string): Promise<Contract> {
    const res = await t.asAdmin("/supplies", {
      name: `Paper ${String(Math.random())}`,
      unit: "box",
    });
    expect(res.statusCode).toBe(201);
    const paper = supplySchema.parse(res.json());
    return entered(companyId, {
      kind: "supplier",
      term: "ongoing",
      startDate: "2026-01-01",
      lines: [{ supplyId: paper.id, quantity: 10, price: 450 }],
    });
  }

  function partnership(companyId: string): Promise<Contract> {
    return entered(companyId, {
      kind: "partnership",
      startDate: "2026-01-01",
      about: "Joint trade fairs",
      accomplishes: "Leads for both",
    });
  }

  const archive = (id: string, body: object): Promise<LightMyRequestResponse> =>
    call("POST", `/contracts/${id}/archive`, body);
  const restore = (id: string, body: object): Promise<LightMyRequestResponse> =>
    call("POST", `/contracts/${id}/restore`, body);

  async function archived(id: string, body: object): Promise<void> {
    expect((await archive(id, body)).statusCode).toBe(204);
  }

  async function restored(id: string, body: object): Promise<Contract> {
    const res = await restore(id, body);
    expect(res.statusCode).toBe(200);
    return contractSchema.parse(res.json());
  }

  function expectProblem(res: LightMyRequestResponse, status: number, name: ProblemName): void {
    expect(res.statusCode).toBe(status);
    expect(isProblem(problemSchema.parse(res.json()), name)).toBe(true);
  }

  async function archivedList(path = "/archived/contracts"): Promise<ArchivedContractPage> {
    const res = await call("GET", path);
    expect(res.statusCode).toBe(200);
    return archivedContractPageSchema.parse(res.json());
  }

  describe("who may", () => {
    it("an Owner archives and restores their Company's Contract, with a new version each time", async () => {
      const globex = await ownedCompany();
      const contract = await sale(globex.id);

      await archived(contract.id, { version: 1 });
      const back = await restored(contract.id, { version: 2 });
      expect({ ...back, updatedAt: contract.updatedAt }).toEqual({ ...contract, version: 3 });
    });

    it("a Member who isn't an Owner may not", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      await as(BEN);
      const contract = await sale(globex.id);

      await as(ADA);
      expectProblem(await archive(contract.id, { version: 1 }), 403, "role-required");
      await as(BEN);
      await archived(contract.id, { version: 1 });
      await as(ADA);
      expectProblem(await restore(contract.id, { version: 2 }), 403, "role-required");
    });
  });

  describe("on its own", () => {
    it("is named as archived where its Company's History gives it as a cause", async () => {
      const globex = await ownedCompany();
      const contract = await sale(globex.id);
      const causes = async () =>
        historyPageSchema.parse((await call("GET", `/companies/${globex.id}/history`)).json())
          .causes.contracts;
      expect(await causes()).toEqual({
        [contract.id]: { kind: "sales", startDate: "2026-01-01", archived: false },
      });

      await archived(contract.id, { version: 1 });

      expect(await causes()).toEqual({
        [contract.id]: { kind: "sales", startDate: "2026-01-01", archived: true },
      });
    });

    it("refuses a stale version, and writes the Note in its History", async () => {
      const globex = await ownedCompany();
      const contract = await sale(globex.id);

      expectProblem(await archive(contract.id, { version: 2 }), 409, "stale-version");
      await archived(contract.id, { version: 1, note: "Entered twice." });
      expectProblem(await restore(contract.id, { version: 1 }), 409, "stale-version");
      await restored(contract.id, { version: 2, note: "It wasn't." });

      const { items } = await history(contract.id);
      expect(
        items.map(({ kind, note, alongWithCompany }) => ({ kind, note, alongWithCompany })),
      ).toEqual([
        { kind: "restored", note: "It wasn't.", alongWithCompany: null },
        { kind: "archived", note: "Entered twice.", alongWithCompany: null },
        expect.objectContaining({ kind: "created" }),
      ]);
    });

    it("vanishes from the Company's Contracts and can't be edited", async () => {
      const globex = await ownedCompany();
      const gone = await sale(globex.id);
      const kept = await sale(globex.id, "2026-02-01");

      await archived(gone.id, { version: 1 });

      expect((await contracts(globex.id)).items.map((c) => c.id)).toEqual([kept.id]);
      expectProblem(
        await t.call("PATCH", `/contracts/${gone.id}`, { version: 2 }),
        404,
        "not-found",
      );
      expectProblem(await archive(gone.id, { version: 2 }), 404, "not-found");
      expectProblem(await restore(kept.id, { version: 1 }), 404, "not-found");
    });

    it("is read with its History by Admins and Owners, and is 404 to other Members", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      await as(BEN);
      const contract = await sale(globex.id);
      await archived(contract.id, { version: 1 });

      const paths = [`/contracts/${contract.id}`, `/contracts/${contract.id}/history`];
      for (const user of [BEN, ADMIN]) {
        await as(user);
        for (const path of paths) expect((await call("GET", path)).statusCode).toBe(200);
      }
      await as(ADA);
      for (const path of paths) expectProblem(await call("GET", path), 404, "not-found");
    });

    it("stops counting: a Customer whose only sales Contract it was has no sales Relationship, and restoring it makes it a Customer again, naming the Contract", async () => {
      const globex = await ownedCompany();
      const contract = await sale(globex.id);
      expect((await company(globex.id)).relationships).toEqual(["customer"]);

      await archived(contract.id, { version: 1 });
      expect((await company(globex.id)).relationships).toEqual([]);
      expect((await companyHistory(globex.id))[0]).toMatchObject({
        kind: "edited",
        author: { id: t.ada.id },
        changes: [{ field: "relationships", old: "customer", new: null }],
        cause: { kind: "contract", id: contract.id },
      });

      await restored(contract.id, { version: 2 });
      expect((await company(globex.id)).relationships).toEqual(["customer"]);
      expect((await companyHistory(globex.id))[0]).toMatchObject({
        changes: [{ field: "relationships", old: null, new: "customer" }],
        cause: { kind: "contract", id: contract.id },
      });
    });

    it("makes a Customer with an ended sales Contract too a Former customer", async () => {
      const globex = await ownedCompany();
      const ended = await sale(globex.id, "2025-01-01");
      await edited(ended.id, { version: 1, lines: [] });
      const running = await sale(globex.id);
      expect((await company(globex.id)).relationships).toEqual(["customer"]);

      await archived(running.id, { version: 1 });

      expect((await company(globex.id)).relationships).toEqual(["former-customer"]);
      expect((await companyHistory(globex.id))[0]).toMatchObject({
        changes: [
          { field: "relationships", old: "customer", new: null },
          { field: "relationships", old: null, new: "former-customer" },
        ],
        cause: { kind: "contract", id: running.id },
      });
    });

    it("stops a supplier Contract counting: the Supplier goes with the Contract as cause, and restoring it brings it back", async () => {
      const globex = await ownedCompany();
      const contract = await supply(globex.id);
      expect((await company(globex.id)).relationships).toEqual(["supplier"]);

      await archived(contract.id, { version: 1 });
      expect((await company(globex.id)).relationships).toEqual([]);
      expect((await companyHistory(globex.id))[0]).toMatchObject({
        kind: "edited",
        author: { id: t.ada.id },
        changes: [{ field: "relationships", old: "supplier", new: null }],
        cause: { kind: "contract", id: contract.id },
      });

      await restored(contract.id, { version: 2 });
      expect((await company(globex.id)).relationships).toEqual(["supplier"]);
      expect((await companyHistory(globex.id))[0]).toMatchObject({
        changes: [{ field: "relationships", old: null, new: "supplier" }],
        cause: { kind: "contract", id: contract.id },
      });
    });

    it("stops a partnership Contract counting: the Partner goes with the Contract as cause, and restoring it brings it back", async () => {
      const globex = await ownedCompany();
      const contract = await partnership(globex.id);
      expect((await company(globex.id)).relationships).toEqual(["partner"]);

      await archived(contract.id, { version: 1 });
      expect((await company(globex.id)).relationships).toEqual([]);
      expect((await companyHistory(globex.id))[0]).toMatchObject({
        kind: "edited",
        author: { id: t.ada.id },
        changes: [{ field: "relationships", old: "partner", new: null }],
        cause: { kind: "contract", id: contract.id },
      });

      await restored(contract.id, { version: 2 });
      expect((await company(globex.id)).relationships).toEqual(["partner"]);
      expect((await companyHistory(globex.id))[0]).toMatchObject({
        changes: [{ field: "relationships", old: null, new: "partner" }],
        cause: { kind: "contract", id: contract.id },
      });
    });

    it("leaves a Relationship set by hand in another group as it is", async () => {
      const globex = await ownedCompany("Globex", ["partner"]);
      const contract = await sale(globex.id);

      await archived(contract.id, { version: 1 });

      const after = await company(globex.id);
      expect(after.relationships).toEqual(["partner"]);
      expect(after.relationshipsSetByHand).toEqual(["partner"]);
    });
  });

  describe("along with its Company", () => {
    it("archives them all, restoring it brings back only those, and the Relationships stay", async () => {
      const globex = await ownedCompany();
      const along = await sale(globex.id);
      const alone = await sale(globex.id, "2026-02-01");
      await archived(alone.id, { version: 1 });
      await as(ADMIN);

      const archiveCompany = await call("POST", `/companies/${globex.id}/archive`, {
        version: 1,
        note: "Closed down",
      });
      expect(archiveCompany.statusCode).toBe(204);
      expect((await history(along.id)).items[0]).toMatchObject({
        kind: "archived",
        note: "Closed down",
        alongWithCompany: { companyId: globex.id },
      });
      for (const version of [2, 99]) {
        const res = await restore(along.id, { version });
        expectProblem(res, 409, "company-archived");
        expect(problemSchema.parse(res.json()).detail).toBe(
          "Globex is archived. Restore Globex first, then this Contract.",
        );
      }

      const restoreCompany = await call("POST", `/companies/${globex.id}/restore`, { version: 2 });
      expect(restoreCompany.statusCode).toBe(200);
      expect(companySchema.parse(restoreCompany.json()).relationships).toEqual(["customer"]);
      expect((await contracts(globex.id)).items.map((c) => c.id)).toEqual([along.id]);
      expect((await history(along.id)).items[0]).toMatchObject({
        kind: "restored",
        alongWithCompany: { companyId: globex.id },
      });
      const relationshipEntries = (await companyHistory(globex.id)).filter((e) =>
        e.changes.some((c) => c.field === "relationships"),
      );
      expect(relationshipEntries).toHaveLength(1);
    });
  });

  describe("the Archived view", () => {
    it("lists them most recently archived first, filtered to the Owner's Companies", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      const initech = await companyOwnedBy("Initech", []);
      await as(ADMIN);
      const first = await sale(globex.id);
      const second = await sale(initech.id);
      await sale(globex.id);
      await archived(first.id, { version: 1 });
      await archived(second.id, { version: 1 });

      const all = await archivedList();
      expect(all.items.map((c) => c.id)).toEqual([second.id, first.id]);
      expect(all.total).toBe(2);
      expect(all.items[1]).toMatchObject({
        kind: "sales",
        company: { id: globex.id, name: "Globex", archived: false },
        archivedAlongWithCompany: false,
      });
      const paged = await archivedList("/archived/contracts?limit=1&offset=1");
      expect(paged.items.map((c) => c.id)).toEqual([first.id]);

      await as(BEN);
      expect((await archivedList()).items.map((c) => c.id)).toEqual([first.id]);
      await as(ADA);
      expect(await archivedList()).toEqual({ items: [], total: 0 });
    });

    it("lists archived Contracts of all three kinds", async () => {
      const globex = await ownedCompany();
      const sold = await sale(globex.id);
      const supplied = await supply(globex.id);
      const partnered = await partnership(globex.id);
      for (const contract of [sold, supplied, partnered]) {
        await archived(contract.id, { version: 1 });
      }

      const { items, total } = await archivedList();
      expect(total).toBe(3);
      expect(items.map((c) => [c.id, c.kind])).toEqual([
        [partnered.id, "partnership"],
        [supplied.id, "supplier"],
        [sold.id, "sales"],
      ]);
      expect(items[0]).toMatchObject({
        about: "Joint trade fairs",
        company: { id: globex.id, archived: false },
        archivedAlongWithCompany: false,
      });
      expect(items[1]).toMatchObject({ lines: [{ quantity: 10, price: 450 }], total: 4500 });
    });

    it("shows which went along with their Company", async () => {
      const globex = await ownedCompany();
      const contract = await sale(globex.id);
      await as(ADMIN);
      expect(
        (await call("POST", `/companies/${globex.id}/archive`, { version: 1 })).statusCode,
      ).toBe(204);

      expect((await archivedList()).items).toEqual([
        expect.objectContaining({
          id: contract.id,
          archivedAlongWithCompany: true,
          company: { id: globex.id, name: "Globex", archived: true },
        }),
      ]);
    });
  });
});
