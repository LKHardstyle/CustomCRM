import {
  companyPageSchema,
  companySchema,
  historyPageSchema,
  isProblem,
  problemSchema,
  type Company,
  type DevSignIn,
  type User,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { BEN, interactionsBed } from "./interactions-bed.ts";
import { signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const CLARA: DevSignIn = {
  entraObjectId: "6f1c2c1e-0000-4000-8000-0000000c1a1a",
  displayName: "Clara Weiss",
  email: "clara@example.com",
  role: "member",
};

const ADMIN: DevSignIn = {
  entraObjectId: "6f1c2c1e-0000-4000-8000-00000000ad31",
  displayName: "Ines Admin",
  email: "ines@example.com",
  role: "admin",
};

/** Owners on Companies (#65): who may choose them, how they show, and their History. */
describe.runIf(url)("Owners on Companies", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague } = t;

  /** An Owner as every Company response names them. */
  const owner = (user: User, deactivated = false) => ({
    id: user.id,
    displayName: user.displayName,
    deactivated,
  });

  async function create(body: object): Promise<LightMyRequestResponse> {
    return call("POST", "/companies", { name: "Globex", ...body });
  }

  async function created(body: object): Promise<Company> {
    const res = await create(body);
    expect(res.statusCode).toBe(201);
    return companySchema.parse(res.json());
  }

  async function update(company: Company, body: object): Promise<LightMyRequestResponse> {
    return call("PATCH", `/companies/${company.id}`, { version: company.version, ...body });
  }

  async function updated(company: Company, body: object): Promise<Company> {
    const res = await update(company, body);
    expect(res.statusCode).toBe(200);
    return companySchema.parse(res.json());
  }

  /** Signs in as this User from now on, and returns them. */
  async function signInAs(user: DevSignIn): Promise<User> {
    t.cookies = await signIn(t.app, user);
    const res = await call("GET", "/auth/me");
    return res.json<{ user: User }>().user;
  }

  function problemOf(res: LightMyRequestResponse) {
    return problemSchema.parse(res.json());
  }

  describe("creating a Company", () => {
    it("names no, one or several Owners, by name, and lists them on every read", async () => {
      const ben = await colleague(BEN);
      const clara = await colleague(CLARA);

      const none = await created({ name: "Initech" });
      expect(none.owners).toEqual([]);

      const one = await created({ name: "Globex", ownerIds: [ben.id] });
      expect(one.owners).toEqual([owner(ben)]);

      // Listed by name; a repeated id names them once.
      const several = await created({ name: "Hooli", ownerIds: [clara.id, ben.id, clara.id] });
      expect(several.owners).toEqual([owner(ben), owner(clara)]);

      const read = await call("GET", `/companies/${several.id}`);
      expect(companySchema.parse(read.json())).toEqual(several);
      const list = companyPageSchema.parse((await call("GET", "/companies")).json());
      expect(list.items.map((company) => company.owners)).toEqual([
        [owner(ben)],
        [owner(ben), owner(clara)],
        [],
      ]);
    });

    it("doesn't make the creator an Owner, and a Member can't name themselves", async () => {
      const ben = await colleague(BEN);

      expect((await created({ name: "Initech" })).owners).toEqual([]);

      const res = await create({ ownerIds: [ben.id, t.ada.id] });
      expect(res.statusCode).toBe(403);
      const problem = problemOf(res);
      expect(isProblem(problem, "cannot-change-owners")).toBe(true);
      expect(problem.detail).toBe(
        "A Member can't make themselves an Owner. Ask an Admin or one of its Owners.",
      );
      // Nothing was created.
      expect(companyPageSchema.parse((await call("GET", "/companies")).json()).total).toBe(1);
    });

    it("lets an Admin name themselves", async () => {
      const ines = await signInAs(ADMIN);
      expect((await created({ ownerIds: [ines.id] })).owners).toEqual([owner(ines)]);
    });

    it("refuses Deactivated Users and Users who don't exist (400), naming each", async () => {
      const ben = await colleague(BEN);
      const clara = await colleague(CLARA);
      await t.deactivate(clara);

      const res = await create({
        ownerIds: [ben.id, clara.id, "00000000-0000-4000-8000-000000000000"],
      });
      expect(res.statusCode).toBe(400);
      const problem = problemOf(res);
      if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
      expect(problem.errors).toEqual([
        { path: "/ownerIds/1", message: "Clara Weiss no longer has access." },
        { path: "/ownerIds/2", message: "There is no such User." },
      ]);
    });

    it("names each refused User at the place the client sent them, repeats included", async () => {
      const ben = await colleague(BEN);
      const clara = await colleague(CLARA);
      await t.deactivate(clara);

      const res = await create({ ownerIds: [ben.id, ben.id, clara.id, clara.id] });
      expect(res.statusCode).toBe(400);
      const problem = problemOf(res);
      if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
      expect(problem.errors).toEqual([
        { path: "/ownerIds/2", message: "Clara Weiss no longer has access." },
      ]);
    });

    it("refuses a Member naming themselves (403) before a name already in use (409)", async () => {
      await created({ name: "Globex" });

      const res = await create({ name: "Globex", ownerIds: [t.ada.id] });
      expect(res.statusCode).toBe(403);
      expect(isProblem(problemOf(res), "cannot-change-owners")).toBe(true);
    });
  });

  describe("changing a Company's Owners", () => {
    it("is refused (403) to a Member who isn't an Owner, though they may edit the rest", async () => {
      const ben = await colleague(BEN);
      const globex = await created({ ownerIds: [ben.id] });

      const res = await update(globex, { ownerIds: [] });
      expect(res.statusCode).toBe(403);
      const problem = problemOf(res);
      expect(isProblem(problem, "cannot-change-owners")).toBe(true);
      expect(problem.detail).toBe(
        "Only an Admin or one of this Company's Owners can change its Owners.",
      );

      // Sending the Owners it already has changes nothing, so the rest of the edit goes through.
      const edited = await updated(globex, { city: "Berlin", ownerIds: [ben.id] });
      expect(edited).toMatchObject({ city: "Berlin", owners: [owner(ben)], version: 2 });
    });

    it("lets an Owner add and remove Owners, themselves included, down to none", async () => {
      const ben = await colleague(BEN);
      const clara = await colleague(CLARA);
      let globex = await created({ ownerIds: [ben.id] });

      await signInAs(BEN);
      globex = await updated(globex, { ownerIds: [ben.id, clara.id] });
      expect(globex.owners).toEqual([owner(ben), owner(clara)]);

      // Ben hands it over to Clara.
      globex = await updated(globex, { ownerIds: [clara.id] });
      expect(globex.owners).toEqual([owner(clara)]);

      // Ben is no longer an Owner, so he can't change them any more.
      expect((await update(globex, { ownerIds: [clara.id, ben.id] })).statusCode).toBe(403);

      // Clara removes the last Owner.
      await signInAs(CLARA);
      globex = await updated(globex, { ownerIds: [] });
      expect(globex.owners).toEqual([]);
    });

    it("doesn't let an Owner who is a Member add themselves back once removed", async () => {
      const ben = await colleague(BEN);
      const globex = await created({ ownerIds: [ben.id] });

      // Ada, a Member, is not an Owner, and naming herself among others is still refused.
      const res = await update(globex, { ownerIds: [ben.id, t.ada.id] });
      expect(res.statusCode).toBe(403);
    });

    it("lets an Admin make any active User an Owner, themselves included, or remove one", async () => {
      const ben = await colleague(BEN);
      let globex = await created({ ownerIds: [ben.id] });

      const ines = await signInAs(ADMIN);
      globex = await updated(globex, { ownerIds: [ines.id, t.ada.id] });
      expect(globex.owners).toEqual([owner(t.ada), owner(ines)]);
    });

    it("keeps a Deactivated Owner, marked as such, until someone removes them", async () => {
      const ben = await colleague(BEN);
      const clara = await colleague(CLARA);
      let globex = await created({ ownerIds: [ben.id, clara.id] });
      await t.deactivate(clara);

      const read = companySchema.parse((await call("GET", `/companies/${globex.id}`)).json());
      expect(read.owners).toEqual([owner(ben), owner(clara, true)]);

      // Adding someone else keeps her; adding her again once removed would be refused.
      await signInAs(BEN);
      globex = await updated(read, { ownerIds: [ben.id, clara.id, t.ada.id] });
      expect(globex.owners).toEqual([owner(t.ada), owner(ben), owner(clara, true)]);

      globex = await updated(globex, { ownerIds: [ben.id, t.ada.id] });
      expect(globex.owners).toEqual([owner(t.ada), owner(ben)]);
      const res = await update(globex, { ownerIds: [ben.id, clara.id] });
      expect(res.statusCode).toBe(400);
    });

    it("needs the version the client loaded (409 if stale), and changes nothing then", async () => {
      const ben = await colleague(BEN);
      const globex = await created({ ownerIds: [ben.id] });
      await signInAs(BEN);
      await updated(globex, { city: "Berlin" });

      const res = await update(globex, { ownerIds: [] });
      expect(res.statusCode).toBe(409);
      expect(isProblem(problemOf(res), "stale-version")).toBe(true);
      const read = companySchema.parse((await call("GET", `/companies/${globex.id}`)).json());
      expect(read.owners).toEqual([owner(ben)]);
    });
  });

  it("can't change the Owners of an archived Company (404), which keeps them", async () => {
    const ines = await signInAs(ADMIN);
    const globex = await created({ ownerIds: [ines.id] });
    const archive = await call("POST", `/companies/${globex.id}/archive`, {
      version: globex.version,
    });
    expect(archive.statusCode).toBe(204);

    const res = await update({ ...globex, version: globex.version + 1 }, { ownerIds: [] });
    expect(res.statusCode).toBe(404);
    const restored = await call("POST", `/companies/${globex.id}/restore`, {
      version: globex.version + 1,
    });
    expect(companySchema.parse(restored.json()).owners).toEqual([owner(ines)]);
  });

  describe("History", () => {
    it("lists each Owner added and removed, by name as it was then", async () => {
      const ben = await colleague(BEN);
      const clara = await colleague(CLARA);
      let globex = await created({ ownerIds: [ben.id] });
      await signInAs(BEN);
      globex = await updated(globex, { ownerIds: [clara.id, t.ada.id] });
      // Renaming Ben later doesn't change what History says.
      await signIn(t.app, { ...BEN, displayName: "Ben Braun" });

      const res = await call("GET", `/companies/${globex.id}/history`);
      const history = historyPageSchema.parse(res.json());
      expect(history.items.map((entry) => [entry.kind, entry.changes])).toEqual([
        [
          "edited",
          [
            { field: "owners", old: "Ben Bauer", new: null },
            { field: "owners", old: null, new: "Ada Lovelace" },
            { field: "owners", old: null, new: "Clara Weiss" },
          ],
        ],
        [
          "created",
          [
            { field: "name", old: null, new: "Globex" },
            { field: "owners", old: null, new: "Ben Bauer" },
          ],
        ],
      ]);
      expect(history.items[0]?.author?.id).toBe(ben.id);
    });

    it("records nothing when the Owners sent are the ones it has", async () => {
      const ben = await colleague(BEN);
      const globex = await created({ ownerIds: [ben.id] });
      await updated(globex, { ownerIds: [ben.id] });
      const history = historyPageSchema.parse(
        (await call("GET", `/companies/${globex.id}/history`)).json(),
      );
      expect(history.items.map((entry) => entry.kind)).toEqual(["created"]);
    });
  });
});
