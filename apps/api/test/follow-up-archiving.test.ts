import {
  archivedFollowUpPageSchema,
  companySchema,
  followUpCountSchema,
  followUpSchema,
  historyPageSchema,
  isProblem,
  problemSchema,
  type ArchivedFollowUpPage,
  type Company,
  type DevSignIn,
  type FollowUp,
  type HistoryPage,
  type ProblemName,
  type User,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { followUpHelpers } from "./follow-ups-bed.ts";
import { BEN, interactionsBed } from "./interactions-bed.ts";
import { ADA, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const ADMIN: DevSignIn = { ...ADA, entraObjectId: "admin", role: "admin" };

/** Archiving and restoring Follow-ups (#73): by Admins and Owners, on their own or with a Company. */
describe.runIf(url)("Archiving and restoring Follow-ups", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague } = t;
  const { edit, followUps, planned } = followUpHelpers(t);

  /** Signs this User in for the calls that follow. */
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

  const archive = (id: string, body: object): Promise<LightMyRequestResponse> =>
    call("POST", `/follow-ups/${id}/archive`, body);
  const restore = (id: string, body: object): Promise<LightMyRequestResponse> =>
    call("POST", `/follow-ups/${id}/restore`, body);

  async function archived(id: string, body: object): Promise<void> {
    expect((await archive(id, body)).statusCode).toBe(204);
  }

  async function restored(id: string, body: object): Promise<FollowUp> {
    const res = await restore(id, body);
    expect(res.statusCode).toBe(200);
    return followUpSchema.parse(res.json());
  }

  async function readHistory(id: string): Promise<HistoryPage> {
    const res = await call("GET", `/follow-ups/${id}/history`);
    expect(res.statusCode).toBe(200);
    return historyPageSchema.parse(res.json());
  }

  function expectProblem(res: LightMyRequestResponse, status: number, name: ProblemName): void {
    expect(res.statusCode).toBe(status);
    expect(isProblem(problemSchema.parse(res.json()), name)).toBe(true);
  }

  const CALL = { description: "Call Maria", dueDate: "2026-12-10" };

  describe("who may", () => {
    it("an Admin archives and restores any Follow-up, with a new version each time", async () => {
      const globex = await t.createCompany();
      const followUp = await planned(globex.id, CALL);

      await as(ADMIN);
      await archived(followUp.id, { version: 1 });
      const back = await restored(followUp.id, { version: 2 });
      expect({ ...back, updatedAt: followUp.updatedAt }).toEqual({ ...followUp, version: 3 });
    });

    it("an Owner archives and restores their Company's Follow-ups", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      const followUp = await planned(globex.id, CALL);

      await as(BEN);
      await archived(followUp.id, { version: 1 });
      await restored(followUp.id, { version: 2 });
    });

    it("a Member who isn't an Owner may not, even as its creator and one of its Users", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      const followUp = await planned(globex.id, CALL);

      expectProblem(await archive(followUp.id, { version: 1 }), 403, "role-required");

      await as(BEN);
      await archived(followUp.id, { version: 1 });
      await as(ADA);
      expectProblem(await restore(followUp.id, { version: 2 }), 403, "role-required");
    });
  });

  describe("on its own", () => {
    it("refuses a Note longer than 500 characters and a stale version", async () => {
      const globex = await t.createCompany();
      const followUp = await planned(globex.id, CALL);
      await as(ADMIN);

      const long = await archive(followUp.id, { version: 1, note: "x".repeat(501) });
      expect(long.statusCode).toBe(400);
      expect(t.invalidPaths(long)).toEqual(["/note"]);
      expectProblem(await archive(followUp.id, { version: 2 }), 409, "stale-version");
      await archived(followUp.id, { version: 1, note: "x".repeat(500) });

      const longer = await restore(followUp.id, { version: 2, note: "x".repeat(501) });
      expect(longer.statusCode).toBe(400);
      expect(t.invalidPaths(longer)).toEqual(["/note"]);
      expectProblem(await restore(followUp.id, { version: 1 }), 409, "stale-version");
    });

    it("writes archived and restored entries in its History, with their Note", async () => {
      const globex = await t.createCompany();
      const followUp = await planned(globex.id, CALL);
      await as(ADMIN);

      await archived(followUp.id, { version: 1, note: "  Planned by mistake.  " });
      await restored(followUp.id, { version: 2 });
      await archived(followUp.id, { version: 3 });
      await restored(followUp.id, { version: 4, note: "It is needed after all." });

      const { items } = await readHistory(followUp.id);
      expect(
        items.map(({ kind, note, changes, alongWithCompany }) => ({
          kind,
          note,
          changes,
          alongWithCompany,
        })),
      ).toEqual([
        { kind: "restored", note: "It is needed after all.", changes: [], alongWithCompany: null },
        { kind: "archived", note: null, changes: [], alongWithCompany: null },
        { kind: "restored", note: null, changes: [], alongWithCompany: null },
        { kind: "archived", note: "Planned by mistake.", changes: [], alongWithCompany: null },
        expect.objectContaining({ kind: "created" }),
      ]);
      expect(items[0]?.author?.displayName).toBe("Ada Lovelace");
    });

    it("vanishes from every list and the count, and can't be edited", async () => {
      const globex = await t.createCompany();
      const maria = await t.createContactPerson(globex.id);
      const interaction = await t.logged(globex.id, t.logBody(maria));
      const body = { ...CALL, contactPersonIds: [maria.id], interactionId: interaction.id };
      const gone = await planned(globex.id, body);
      const done = await planned(globex.id, body);
      await t.call("PATCH", `/follow-ups/${done.id}`, { version: 1, done: true });
      const kept = await planned(globex.id, body);

      await as(ADMIN);
      await archived(gone.id, { version: 1 });
      await archived(done.id, { version: 2 });
      await as(ADA);

      const lists = [
        `/companies/${globex.id}/follow-ups?includeDone=true`,
        `/contact-persons/${maria.id}/follow-ups?includeDone=true`,
        `/interactions/${interaction.id}/follow-ups?includeDone=true`,
        `/users/${t.ada.id}/follow-ups?includeDone=true`,
      ];
      for (const path of lists) {
        const page = await followUps(path);
        expect(page.items.map((f) => f.id)).toEqual([kept.id]);
        expect(page.total).toBe(1);
      }
      const count = await t.call("GET", "/follow-ups/count?today=2026-12-31");
      expect(followUpCountSchema.parse(count.json())).toEqual({ count: 1 });

      expectProblem(await edit(gone.id, { version: 2, description: "Call" }), 404, "not-found");
      await as(ADMIN);
      expectProblem(await edit(gone.id, { version: 2, description: "Call" }), 404, "not-found");
    });

    it("is read with its History by Admins and Owners, and is 404 to other Members", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      const followUp = await planned(globex.id, CALL);
      await as(BEN);
      await archived(followUp.id, { version: 1, note: "Not needed" });

      const paths = [`/follow-ups/${followUp.id}`, `/follow-ups/${followUp.id}/history`];
      for (const user of [BEN, ADMIN]) {
        await as(user);
        for (const path of paths) expect((await call("GET", path)).statusCode).toBe(200);
      }
      const read = await call("GET", `/follow-ups/${followUp.id}`);
      expect(followUpSchema.parse(read.json())).toMatchObject({ id: followUp.id, version: 2 });

      await as(ADA);
      for (const path of paths) expectProblem(await call("GET", path), 404, "not-found");
    });

    it("keeps its link to an Interaction archived since, marked archived", async () => {
      const globex = await t.createCompany();
      const maria = await t.createContactPerson(globex.id);
      const interaction = await t.logged(globex.id, t.logBody(maria));
      const followUp = await planned(globex.id, { ...CALL, interactionId: interaction.id });

      await as(ADMIN);
      const res = await call("POST", `/interactions/${interaction.id}/archive`, { version: 1 });
      expect(res.statusCode).toBe(204);
      const read = followUpSchema.parse((await call("GET", `/follow-ups/${followUp.id}`)).json());
      expect(read).toMatchObject({
        version: 1,
        interaction: { id: interaction.id, archived: true },
      });
    });
  });

  describe("along with its Company", () => {
    it("archives them all, Done or not, and restoring it brings back only those", async () => {
      const globex = await t.createCompany();
      const open = await planned(globex.id, CALL);
      const done = await planned(globex.id, CALL);
      await edit(done.id, { version: 1, done: true });
      const alone = await planned(globex.id, CALL);
      await as(ADMIN);
      await archived(alone.id, { version: 1, note: "Planned by mistake." });

      const archive = await call("POST", `/companies/${globex.id}/archive`, {
        version: 1,
        note: "Closed down",
      });
      expect(archive.statusCode).toBe(204);
      for (const { id } of [open, done]) {
        expectProblem(await edit(id, { version: 3, description: "Call" }), 404, "not-found");
        const [entry] = (await readHistory(id)).items;
        expect(entry).toMatchObject({
          kind: "archived",
          note: "Closed down",
          alongWithCompany: { companyId: globex.id },
        });
      }

      const restore = await call("POST", `/companies/${globex.id}/restore`, { version: 2 });
      expect(restore.statusCode).toBe(200);
      const all = await followUps(`/companies/${globex.id}/follow-ups?includeDone=true`);
      expect(all.items.map((f) => f.id).sort()).toEqual([open.id, done.id].sort());
      expect(all.items.find((f) => f.id === done.id)?.done).not.toBeNull();
      const [entry] = (await readHistory(open.id)).items;
      expect(entry).toMatchObject({ kind: "restored", alongWithCompany: { companyId: globex.id } });
      expect((await readHistory(alone.id)).items[0]).toMatchObject({ kind: "archived" });
    });

    it("can't be restored on its own while its Company is archived, whatever the version", async () => {
      const globex = await t.createCompany();
      const followUp = await planned(globex.id, CALL);
      await as(ADMIN);
      await archived(followUp.id, { version: 1 });
      expect(
        (await call("POST", `/companies/${globex.id}/archive`, { version: 1 })).statusCode,
      ).toBe(204);

      for (const version of [2, 99]) {
        const res = await restore(followUp.id, { version });
        expectProblem(res, 409, "company-archived");
        expect(problemSchema.parse(res.json()).detail).toBe(
          "Globex is archived. Restore Globex first, then this Follow-up.",
        );
      }
    });
  });

  describe("the Archived view", () => {
    async function archivedList(path = "/archived/follow-ups"): Promise<ArchivedFollowUpPage> {
      const res = await call("GET", path);
      expect(res.statusCode).toBe(200);
      return archivedFollowUpPageSchema.parse(res.json());
    }

    it("lists them most recently archived first, filtered to the Owner's Companies", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      const initech = await companyOwnedBy("Initech", []);
      const first = await planned(globex.id, CALL);
      const second = await planned(initech.id, CALL);
      const third = await planned(globex.id, CALL);
      await planned(globex.id, CALL);
      await as(ADMIN);
      await archived(first.id, { version: 1 });
      await archived(second.id, { version: 1 });
      await archived(third.id, { version: 1 });

      const all = await archivedList();
      expect(all.items.map((f) => f.id)).toEqual([third.id, second.id, first.id]);
      expect(all.total).toBe(3);
      expect(all.items[0]).toMatchObject({
        company: { id: globex.id, name: "Globex", archived: false },
        archivedAlongWithCompany: false,
        description: "Call Maria",
      });
      const paged = await archivedList("/archived/follow-ups?limit=1&offset=1");
      expect(paged.items.map((f) => f.id)).toEqual([second.id]);
      expect(paged.total).toBe(3);

      await as(BEN);
      expect((await archivedList()).items.map((f) => f.id)).toEqual([third.id, first.id]);
      await as(ADA);
      expect(await archivedList()).toEqual({ items: [], total: 0 });
    });

    it("shows which went along with their Company", async () => {
      const globex = await t.createCompany();
      const alone = await planned(globex.id, CALL);
      const along = await planned(globex.id, CALL);
      await as(ADMIN);
      await archived(alone.id, { version: 1 });
      expect(
        (await call("POST", `/companies/${globex.id}/archive`, { version: 1 })).statusCode,
      ).toBe(204);

      const { items } = await archivedList();
      expect(
        items.map((f) => [f.id, f.archivedAlongWithCompany, f.company.archived]).sort(),
      ).toEqual(
        [
          [alone.id, false, true],
          [along.id, true, true],
        ].sort(),
      );
    });
  });
});
