import {
  archivedCompanyPageSchema,
  archivedContactPersonPageSchema,
  archivedInteractionPageSchema,
  companySchema,
  contactPersonSchema,
  historyPageSchema,
  interactionSchema,
  isProblem,
  meSchema,
  problemSchema,
  type Company,
  type DevSignIn,
  type HistoryPage,
  type User,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { requireAdminPowers } from "../src/contacts/owners.ts";
import { testDatabaseUrl } from "./db.ts";
import { BEN, interactionsBed } from "./interactions-bed.ts";
import { ADA, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const ADMIN: DevSignIn = {
  entraObjectId: "6f1c2c1e-0000-4000-8000-00000000ad31",
  displayName: "Ines Admin",
  email: "ines@example.com",
  role: "admin",
};

/** A promise and the function that settles it. */
function deferred(): { promise: Promise<undefined>; resolve: (value: undefined) => void } {
  let resolve: (value: undefined) => void = () => undefined;
  const promise = new Promise<undefined>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** What Owners may do (#66, ADR 0006): archive, restore and read archived records of their Companies. */
describe.runIf(url)("What Owners may do", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague } = t;

  /** Signs in as this User from now on. */
  async function signInAs(user: DevSignIn): Promise<void> {
    t.cookies = await signIn(t.app, user);
  }

  /** Creates a Company as an Admin, with these Owners, and goes back to Ada. */
  async function companyOwnedBy(name: string, owners: readonly User[]): Promise<Company> {
    await signInAs(ADMIN);
    const res = await call("POST", "/companies", { name, ownerIds: owners.map((u) => u.id) });
    expect(res.statusCode).toBe(201);
    await signInAs(ADA);
    return companySchema.parse(res.json());
  }

  async function ok(
    method: "GET" | "POST" | "PATCH",
    path: string,
    payload?: object,
  ): Promise<LightMyRequestResponse> {
    const res = await call(method, path, payload);
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res;
  }

  async function history(path: string): Promise<HistoryPage> {
    return historyPageSchema.parse((await ok("GET", `${path}/history`)).json());
  }

  /** Asserts the answer is the 403 a Member gets for a Company they don't own. */
  function expectRefused(res: LightMyRequestResponse): void {
    expect(res.statusCode).toBe(403);
    const problem = problemSchema.parse(res.json());
    expect(isProblem(problem, "role-required")).toBe(true);
    expect(problem.detail).toBe("Only an Admin or one of this Company's Owners can do this.");
  }

  describe("an Owner who is a Member", () => {
    it("archives and restores their Company, along with its people and Interactions, with a Note", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const maria = await t.createContactPerson(globex.id);
      const interaction = await t.logged(globex.id, t.logBody(maria));

      await ok("POST", `/companies/${globex.id}/archive`, { version: 1, note: "Closed down" });
      expect((await call("GET", `/contact-persons/${maria.id}`)).statusCode).toBe(404);
      expect((await history(`/interactions/${interaction.id}`)).items[0]).toMatchObject({
        kind: "archived",
        note: "Closed down",
      });
      expect((await history(`/companies/${globex.id}`)).items[0]).toMatchObject({
        kind: "archived",
        note: "Closed down",
      });

      const restored = companySchema.parse(
        (await ok("POST", `/companies/${globex.id}/restore`, { version: 2, note: "Back" })).json(),
      );
      expect(restored.owners.map((o) => o.id)).toEqual([t.ada.id]);
      expect((await call("GET", `/contact-persons/${maria.id}`)).statusCode).toBe(200);
      expect((await history(`/contact-persons/${maria.id}`)).items[0]).toMatchObject({
        kind: "restored",
        note: "Back",
      });
      expect((await call("GET", `/interactions/${interaction.id}`)).statusCode).toBe(200);
    });

    it("archives and restores a Contact person of their Company, with a Note", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const maria = await t.createContactPerson(globex.id);

      await ok("POST", `/contact-persons/${maria.id}/archive`, { version: 1, note: "Left" });
      const restored = contactPersonSchema.parse(
        (
          await ok("POST", `/contact-persons/${maria.id}/restore`, { version: 2, note: "Back" })
        ).json(),
      );
      expect(restored.companyId).toBe(globex.id);
      expect((await history(`/contact-persons/${maria.id}`)).items.slice(0, 2)).toMatchObject([
        { kind: "restored", note: "Back" },
        { kind: "archived", note: "Left" },
      ]);
    });

    it("archives and restores an Interaction of their Company, with a Note", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const maria = await t.createContactPerson(globex.id);
      // Logged by someone else: archiving goes by the Company, not by who took part.
      await signInAs(ADMIN);
      const ines = (await call("GET", "/auth/me")).json<{ user: User }>().user;
      const interaction = await t.logged(globex.id, t.logBody(maria, { userIds: [ines.id] }));
      await signInAs(ADA);

      await ok("POST", `/interactions/${interaction.id}/archive`, { version: 1, note: "Wrong" });
      const restored = interactionSchema.parse(
        (
          await ok("POST", `/interactions/${interaction.id}/restore`, { version: 2, note: "Ok" })
        ).json(),
      );
      expect(restored.id).toBe(interaction.id);
      expect((await history(`/interactions/${interaction.id}`)).items.slice(0, 2)).toMatchObject([
        { kind: "restored", note: "Ok" },
        { kind: "archived", note: "Wrong" },
      ]);
    });
  });

  describe("a Member who isn't an Owner", () => {
    it("is refused archiving and restoring, with 403, and nothing changes", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      const maria = await t.createContactPerson(globex.id);
      const interaction = await t.logged(globex.id, t.logBody(maria));

      expectRefused(await call("POST", `/companies/${globex.id}/archive`, { version: 1 }));
      expectRefused(await call("POST", `/contact-persons/${maria.id}/archive`, { version: 1 }));
      expectRefused(await call("POST", `/interactions/${interaction.id}/archive`, { version: 1 }));
      expect(companySchema.parse((await ok("GET", `/companies/${globex.id}`)).json()).version).toBe(
        1,
      );

      // Archived by Ben, their Owner: Ada still can't restore them.
      await signInAs(BEN);
      await ok("POST", `/interactions/${interaction.id}/archive`, { version: 1 });
      await ok("POST", `/contact-persons/${maria.id}/archive`, { version: 1 });
      await ok("POST", `/companies/${globex.id}/archive`, { version: 1 });
      await signInAs(ADA);
      expectRefused(await call("POST", `/companies/${globex.id}/restore`, { version: 2 }));
      expectRefused(await call("POST", `/contact-persons/${maria.id}/restore`, { version: 2 }));
      expectRefused(await call("POST", `/interactions/${interaction.id}/restore`, { version: 2 }));
    });

    it("is refused once removed as an Owner, even what they archived themselves", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const maria = await t.createContactPerson(globex.id);
      await ok("POST", `/contact-persons/${maria.id}/archive`, { version: 1 });

      // Ada removes herself.
      await ok("PATCH", `/companies/${globex.id}`, { version: 1, ownerIds: [] });
      expectRefused(await call("POST", `/companies/${globex.id}/archive`, { version: 2 }));
      expectRefused(await call("POST", `/contact-persons/${maria.id}/restore`, { version: 2 }));
    });
  });

  describe("the check in the transaction of the change", () => {
    it("holds off removing an Owner until the change they are making is done", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const checked = deferred();
      const release = deferred();
      const change = t.db.transaction().execute(async (trx) => {
        await requireAdminPowers(trx, [globex.id], { id: t.ada.id, role: "member" });
        checked.resolve(undefined);
        await release.promise;
      });
      await checked.promise;

      let removed = false;
      const removal = call("PATCH", `/companies/${globex.id}`, { version: 1, ownerIds: [] }).then(
        (res) => {
          removed = true;
          return res;
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(removed).toBe(false);

      release.resolve(undefined);
      await change;
      expect((await removal).statusCode).toBe(200);
    });
  });

  describe("restoring a Contact person whose Company is archived into another Company", () => {
    it("needs an Admin's powers at both Companies", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const initech = await companyOwnedBy("Initech", [t.ada]);
      const hooli = await companyOwnedBy("Hooli", [ben]);
      const maria = await t.createContactPerson(globex.id);
      await ok("POST", `/companies/${globex.id}/archive`, { version: 1 });

      // Owner of the old Company only.
      expectRefused(
        await call("POST", `/contact-persons/${maria.id}/restore`, {
          version: 2,
          companyId: hooli.id,
        }),
      );
      // Owner of the new Company only.
      await signInAs(BEN);
      expectRefused(
        await call("POST", `/contact-persons/${maria.id}/restore`, {
          version: 2,
          companyId: hooli.id,
        }),
      );
      // Owner of both.
      await signInAs(ADA);
      const restored = contactPersonSchema.parse(
        (
          await ok("POST", `/contact-persons/${maria.id}/restore`, {
            version: 2,
            companyId: initech.id,
          })
        ).json(),
      );
      expect(restored.companyId).toBe(initech.id);
    });

    it("refuses a Member without powers at the chosen Company before saying it is gone", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const hooli = await companyOwnedBy("Hooli", [ben]);
      const maria = await t.createContactPerson(globex.id);
      await ok("POST", `/companies/${globex.id}/archive`, { version: 1 });
      await signInAs(ADMIN);
      await ok("POST", `/companies/${hooli.id}/archive`, { version: 1 });
      await signInAs(ADA);

      // Archived, and owned by Ben: Ada learns nothing about it.
      expectRefused(
        await call("POST", `/contact-persons/${maria.id}/restore`, {
          version: 2,
          companyId: hooli.id,
        }),
      );
      // No such Company.
      expectRefused(
        await call("POST", `/contact-persons/${maria.id}/restore`, {
          version: 2,
          companyId: "00000000-0000-4000-8000-000000000000",
        }),
      );
      // Stale too: the 403 still comes first.
      expectRefused(
        await call("POST", `/contact-persons/${maria.id}/restore`, {
          version: 1,
          companyId: hooli.id,
        }),
      );
    });

    it("tells an Owner of the chosen Company that it is archived (404)", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const initech = await companyOwnedBy("Initech", [t.ada]);
      const maria = await t.createContactPerson(globex.id);
      await ok("POST", `/companies/${globex.id}/archive`, { version: 1 });
      await ok("POST", `/companies/${initech.id}/archive`, { version: 1 });

      const res = await call("POST", `/contact-persons/${maria.id}/restore`, {
        version: 2,
        companyId: initech.id,
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("the Archived view", () => {
    it("lists only the archived records of the Companies a Member owns", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const hooli = await companyOwnedBy("Hooli", [ben]);
      const maria = await t.createContactPerson(globex.id);
      const gavin = await t.createContactPerson(hooli.id, "Gavin", "Belson");
      const atGlobex = await t.logged(globex.id, t.logBody(maria));
      const atHooli = await t.logged(hooli.id, t.logBody(gavin));
      await signInAs(ADMIN);
      for (const path of [
        `/interactions/${atGlobex.id}`,
        `/interactions/${atHooli.id}`,
        `/contact-persons/${maria.id}`,
        `/contact-persons/${gavin.id}`,
      ]) {
        await ok("POST", `${path}/archive`, { version: 1 });
      }
      await ok("POST", `/companies/${hooli.id}/archive`, { version: 1 });
      await signInAs(ADA);

      const companies = archivedCompanyPageSchema.parse(
        (await ok("GET", "/archived/companies")).json(),
      );
      expect(companies).toMatchObject({ total: 0, items: [] });
      const people = archivedContactPersonPageSchema.parse(
        (await ok("GET", "/archived/contact-persons")).json(),
      );
      expect(people.total).toBe(1);
      expect(people.items.map((cp) => cp.id)).toEqual([maria.id]);
      const interactions = archivedInteractionPageSchema.parse(
        (await ok("GET", "/archived/interactions")).json(),
      );
      expect(interactions.total).toBe(1);
      expect(interactions.items.map((i) => i.id)).toEqual([atGlobex.id]);

      // An Admin sees everything.
      await signInAs(ADMIN);
      const all = archivedContactPersonPageSchema.parse(
        (await ok("GET", "/archived/contact-persons")).json(),
      );
      expect(all.total).toBe(2);
    });

    it("lists a Member's only Company when it is archived, with what went with it", async () => {
      const globex = await companyOwnedBy("Globex", [t.ada]);
      const maria = await t.createContactPerson(globex.id);
      const interaction = await t.logged(globex.id, t.logBody(maria));
      await ok("POST", `/companies/${globex.id}/archive`, { version: 1 });

      const companies = archivedCompanyPageSchema.parse(
        (await ok("GET", "/archived/companies")).json(),
      );
      expect(companies.items).toMatchObject([{ id: globex.id, contactPersonsAlongWith: 1 }]);
      const people = archivedContactPersonPageSchema.parse(
        (await ok("GET", "/archived/contact-persons")).json(),
      );
      expect(people.items.map((cp) => cp.id)).toEqual([maria.id]);
      const interactions = archivedInteractionPageSchema.parse(
        (await ok("GET", "/archived/interactions")).json(),
      );
      expect(interactions.items.map((i) => i.id)).toEqual([interaction.id]);
    });

    it("is empty for a Member who owns nothing", async () => {
      const globex = await companyOwnedBy("Globex", []);
      await signInAs(ADMIN);
      await ok("POST", `/companies/${globex.id}/archive`, { version: 1 });
      await signInAs(ADA);
      for (const path of [
        "/archived/companies",
        "/archived/contact-persons",
        "/archived/interactions",
      ]) {
        expect((await ok("GET", path)).json()).toEqual({ items: [], total: 0 });
      }
    });
  });

  describe("who am I", () => {
    it("names the Companies the User owns, archived or not", async () => {
      const me = async (): Promise<unknown> =>
        meSchema.parse((await ok("GET", "/auth/me")).json()).ownedCompanyIds;
      expect(await me()).toEqual([]);

      const globex = await companyOwnedBy("Globex", [t.ada]);
      const initech = await companyOwnedBy("Initech", [t.ada]);
      await companyOwnedBy("Hooli", []);
      await ok("POST", `/companies/${globex.id}/archive`, { version: 1 });
      expect(await me()).toEqual([globex.id, initech.id].sort());
    });
  });

  describe("archived records and their History", () => {
    it("are read by their Company's Owners, and are 404 to other Members", async () => {
      const ben = await colleague(BEN);
      const globex = await companyOwnedBy("Globex", [ben]);
      const maria = await t.createContactPerson(globex.id);
      const interaction = await t.logged(globex.id, t.logBody(maria));
      await signInAs(BEN);
      await ok("POST", `/interactions/${interaction.id}/archive`, { version: 1 });
      await ok("POST", `/companies/${globex.id}/archive`, { version: 1 });

      const paths = [
        `/companies/${globex.id}/history`,
        `/contact-persons/${maria.id}/history`,
        `/interactions/${interaction.id}/history`,
        `/interactions/${interaction.id}`,
      ];
      for (const path of paths) await ok("GET", path);

      await signInAs(ADA);
      for (const path of paths) {
        const res = await call("GET", path);
        expect(res.statusCode).toBe(404);
        expect(isProblem(problemSchema.parse(res.json()), "not-found")).toBe(true);
      }
    });
  });
});
