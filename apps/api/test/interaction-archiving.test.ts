import {
  archivedInteractionPageSchema,
  historyPageSchema,
  interactionSchema,
  isProblem,
  problemSchema,
  type ContactPerson,
  type HistoryPage,
  type Interaction,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { interactionsBed, MINUTE, MISSING_ID, NOW } from "./interactions-bed.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/** A moment `minutes` before the server's clock. */
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * MINUTE).toISOString();

/** Archiving and restoring Interactions (#53): by an Admin, on their own or along with a Company. */
describe.runIf(url)("Archiving and restoring Interactions", () => {
  const t = interactionsBed(url ?? "");
  const { call, createCompany, createContactPerson, logBody, logged, list } = t;

  /** Calls a route as a signed-in Admin (Ada is a Member). */
  async function asAdmin(
    method: "GET" | "POST",
    path: string,
    payload?: object,
  ): Promise<LightMyRequestResponse> {
    return t.app.inject({
      method,
      url: `/api${path}`,
      headers: CSRF,
      cookies: await signIn(t.app, { ...ADA, entraObjectId: "admin", role: "admin" }),
      ...(payload === undefined ? {} : { payload }),
    });
  }

  async function archived(id: string, body: object): Promise<void> {
    expect((await asAdmin("POST", `/interactions/${id}/archive`, body)).statusCode).toBe(204);
  }

  async function restored(id: string, body: object): Promise<Interaction> {
    const res = await asAdmin("POST", `/interactions/${id}/restore`, body);
    expect(res.statusCode).toBe(200);
    return interactionSchema.parse(res.json());
  }

  async function adminHistory(id: string): Promise<HistoryPage> {
    const res = await asAdmin("GET", `/interactions/${id}/history`);
    expect(res.statusCode).toBe(200);
    return historyPageSchema.parse(res.json());
  }

  /** Globex with Maria, and a call to her an hour ago, in which Ada took part. */
  async function callToMaria(): Promise<{
    globexId: string;
    maria: ContactPerson;
    interaction: Interaction;
  }> {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const interaction = await logged(globex.id, logBody(maria));
    return { globexId: globex.id, maria, interaction };
  }

  /** Every list the Interaction could be in, for Ada. */
  async function listedIds(globexId: string, maria: ContactPerson): Promise<string[][]> {
    return Promise.all(
      [
        `/companies/${globexId}/interactions`,
        `/contact-persons/${maria.id}/interactions`,
        `/users/${t.ada.id}/interactions`,
      ].map(async (path) => (await list(path)).items.map((i) => i.id)),
    );
  }

  describe("on its own", () => {
    it("vanishes from every list; it and its History stay with Admins", async () => {
      const { globexId, maria, interaction } = await callToMaria();
      const kept = await logged(globexId, logBody(maria, { happenedAt: ago(120) }));

      await archived(interaction.id, { version: 1, note: "  Logged against the wrong Company.  " });

      expect(await listedIds(globexId, maria)).toEqual([[kept.id], [kept.id], [kept.id]]);
      // A Member is told it's gone, as for any archived record.
      expect((await call("GET", `/interactions/${interaction.id}`)).statusCode).toBe(404);
      expect((await call("GET", `/interactions/${interaction.id}/history`)).statusCode).toBe(404);

      const read = await asAdmin("GET", `/interactions/${interaction.id}`);
      expect(read.statusCode).toBe(200);
      expect(interactionSchema.parse(read.json())).toMatchObject({
        id: interaction.id,
        version: 2,
      });
      const [entry] = (await adminHistory(interaction.id)).items;
      expect(entry).toMatchObject({
        kind: "archived",
        changes: [],
        note: "Logged against the wrong Company.",
        alongWithCompany: null,
        author: { displayName: "Ada Lovelace" },
      });
    });

    it("can't be edited while archived", async () => {
      const { interaction } = await callToMaria();
      await archived(interaction.id, { version: 1 });
      const res = await call("PATCH", `/interactions/${interaction.id}`, {
        version: 2,
        kind: "email",
      });
      expect(res.statusCode).toBe(404);
    });

    it("is restored, without a note or with one, back into every list", async () => {
      const { globexId, maria, interaction } = await callToMaria();
      await archived(interaction.id, { version: 1 });
      expect((await adminHistory(interaction.id)).items[0]?.note).toBeNull();

      const back = await restored(interaction.id, { version: 2 });
      expect({ ...back, updatedAt: interaction.updatedAt }).toEqual({ ...interaction, version: 3 });
      expect(await listedIds(globexId, maria)).toEqual([
        [interaction.id],
        [interaction.id],
        [interaction.id],
      ]);
      expect((await call("GET", `/interactions/${interaction.id}`)).statusCode).toBe(200);
      const [restore] = (await adminHistory(interaction.id)).items;
      expect(restore).toMatchObject({ kind: "restored", note: null, alongWithCompany: null });

      await archived(interaction.id, { version: 3 });
      await restored(interaction.id, { version: 4, note: "It was Globex after all." });
      const [again] = (await adminHistory(interaction.id)).items;
      expect(again).toMatchObject({ kind: "restored", note: "It was Globex after all." });
    });

    it("refuses a note over 500 characters, and a blank one is none", async () => {
      const { interaction } = await callToMaria();
      const long = await asAdmin("POST", `/interactions/${interaction.id}/archive`, {
        version: 1,
        note: "x".repeat(501),
      });
      expect(t.invalidPaths(long)).toEqual(["/note"]);

      await archived(interaction.id, { version: 1, note: "   " });
      expect((await adminHistory(interaction.id)).items[0]?.note).toBeNull();
    });

    it("answers a Member 403, archiving or restoring", async () => {
      const { interaction } = await callToMaria();
      const archive = await call("POST", `/interactions/${interaction.id}/archive`, {
        version: 1,
      });
      expect(archive.statusCode).toBe(403);
      expect((await call("GET", `/interactions/${interaction.id}`)).statusCode).toBe(200);

      await archived(interaction.id, { version: 1 });
      const restore = await call("POST", `/interactions/${interaction.id}/restore`, {
        version: 2,
      });
      expect(restore.statusCode).toBe(403);
      expect((await call("GET", `/interactions/${interaction.id}`)).statusCode).toBe(404);
    });

    it("answers 409 to a stale version, and 404 to what isn't there to archive or restore", async () => {
      const { interaction } = await callToMaria();
      await call("PATCH", `/interactions/${interaction.id}`, { version: 1, kind: "email" });

      const stale = await asAdmin("POST", `/interactions/${interaction.id}/archive`, {
        version: 1,
      });
      expect(stale.statusCode).toBe(409);
      expect(isProblem(problemSchema.parse(stale.json()), "stale-version")).toBe(true);
      expect((await call("GET", `/interactions/${interaction.id}`)).statusCode).toBe(200);

      // Restoring one that isn't archived, archiving one that is, and one that doesn't exist.
      const active = await asAdmin("POST", `/interactions/${interaction.id}/restore`, {
        version: 2,
      });
      expect(active.statusCode).toBe(404);
      await archived(interaction.id, { version: 2 });
      const twice = await asAdmin("POST", `/interactions/${interaction.id}/archive`, {
        version: 3,
      });
      expect(twice.statusCode).toBe(404);
      const missing = await asAdmin("POST", `/interactions/${MISSING_ID}/archive`, { version: 1 });
      expect(missing.statusCode).toBe(404);

      const staleRestore = await asAdmin("POST", `/interactions/${interaction.id}/restore`, {
        version: 2,
      });
      expect(staleRestore.statusCode).toBe(409);
      expect((await call("GET", `/interactions/${interaction.id}`)).statusCode).toBe(404);
    });
  });

  describe("along with its Company", () => {
    it("is archived with it, and restored with it; one archived on its own stays archived", async () => {
      const { globexId, maria, interaction } = await callToMaria();
      const onItsOwn = await logged(globexId, logBody(maria, { happenedAt: ago(120) }));
      await archived(onItsOwn.id, { version: 1 });

      const archive = await asAdmin("POST", `/companies/${globexId}/archive`, {
        version: 1,
        note: "Globex went bust.",
      });
      expect(archive.statusCode).toBe(204);

      expect((await call("GET", `/interactions/${interaction.id}`)).statusCode).toBe(404);
      const companyEntry = historyPageSchema.parse(
        (await asAdmin("GET", `/companies/${globexId}/history`)).json(),
      ).items[0];
      const [entry] = (await adminHistory(interaction.id)).items;
      expect(entry).toMatchObject({
        kind: "archived",
        note: "Globex went bust.",
        alongWithCompany: { companyId: globexId, entryId: companyEntry?.id },
      });
      // The one already archived on its own gets no second entry.
      expect((await adminHistory(onItsOwn.id)).items.map((e) => e.kind)).toEqual([
        "archived",
        "created",
      ]);

      const restore = await asAdmin("POST", `/companies/${globexId}/restore`, { version: 2 });
      expect(restore.statusCode).toBe(200);

      expect((await list(`/companies/${globexId}/interactions`)).items.map((i) => i.id)).toEqual([
        interaction.id,
      ]);
      const [back] = (await adminHistory(interaction.id)).items;
      const companyRestore = historyPageSchema.parse(
        (await asAdmin("GET", `/companies/${globexId}/history`)).json(),
      ).items[0];
      expect(back).toMatchObject({
        kind: "restored",
        note: null,
        alongWithCompany: { companyId: globexId, entryId: companyRestore?.id },
      });
      expect((await call("GET", `/interactions/${onItsOwn.id}`)).statusCode).toBe(404);
    });

    it("can't be restored on its own while its Company is archived", async () => {
      const { globexId, interaction } = await callToMaria();
      await archived(interaction.id, { version: 1 });
      expect(
        (await asAdmin("POST", `/companies/${globexId}/archive`, { version: 1 })).statusCode,
      ).toBe(204);

      const res = await asAdmin("POST", `/interactions/${interaction.id}/restore`, { version: 2 });
      expect(res.statusCode).toBe(409);
      expect(isProblem(problemSchema.parse(res.json()), "company-archived")).toBe(true);
      expect(problemSchema.parse(res.json()).detail).toBe(
        "Globex is archived. Restore Globex first, then this Interaction.",
      );
      // Nothing changed: it is still archived, at the same version.
      expect((await asAdmin("GET", `/interactions/${interaction.id}`)).json()).toMatchObject({
        version: 2,
      });

      // Restoring the Company leaves it archived, as it was archived on its own.
      expect(
        (await asAdmin("POST", `/companies/${globexId}/restore`, { version: 2 })).statusCode,
      ).toBe(200);
      expect((await call("GET", `/interactions/${interaction.id}`)).statusCode).toBe(404);
      await restored(interaction.id, { version: 2 });
    });

    it("says its Company is archived even to a restore at a stale version", async () => {
      const { globexId, interaction } = await callToMaria();
      expect(
        (await asAdmin("POST", `/companies/${globexId}/archive`, { version: 1 })).statusCode,
      ).toBe(204);

      // Archiving it along with Globex moved it to version 2: version 1 is stale.
      const res = await asAdmin("POST", `/interactions/${interaction.id}/restore`, { version: 1 });
      expect(res.statusCode).toBe(409);
      expect(isProblem(problemSchema.parse(res.json()), "company-archived")).toBe(true);
    });
  });

  describe("Unanswered", () => {
    it("an archived reply no longer answers an email, and an archived email isn't Unanswered", async () => {
      const { globexId, maria } = await callToMaria();
      const email = await logged(
        globexId,
        logBody(maria, { kind: "email", happenedAt: ago(3 * 60) }),
      );
      const reply = await logged(
        globexId,
        logBody(maria, { kind: "email", direction: "incoming", happenedAt: ago(2 * 60) }),
      );
      expect((await list("/interactions/unanswered")).total).toBe(0);

      await archived(reply.id, { version: 1 });
      const waiting = await list("/interactions/unanswered");
      expect(waiting.items.map((i) => [i.id, i.unanswered])).toEqual([[email.id, true]]);

      await archived(email.id, { version: 1 });
      expect(await list("/interactions/unanswered")).toEqual({ items: [], total: 0 });
      expect(await list(`/interactions/unanswered?userId=${t.ada.id}`)).toEqual({
        items: [],
        total: 0,
      });
    });
  });

  describe("the Archived view", () => {
    it("lists archived Interactions, most recently archived first, none to a Member who owns none", async () => {
      const { globexId, maria, interaction } = await callToMaria();
      const initech = await createCompany("Initech");
      const peter = await createContactPerson(initech.id, "Peter", "Gibbons");
      const atInitech = await logged(initech.id, logBody(peter));
      await logged(globexId, logBody(maria, { happenedAt: ago(5) }));

      await archived(interaction.id, { version: 1 });
      expect(
        (await asAdmin("POST", `/companies/${initech.id}/archive`, { version: 1 })).statusCode,
      ).toBe(204);

      const res = await asAdmin("GET", "/archived/interactions");
      expect(res.statusCode).toBe(200);
      const page = archivedInteractionPageSchema.parse(res.json());
      expect(page.total).toBe(2);
      expect(
        page.items.map((i) => [
          i.id,
          i.company.name,
          i.company.archived,
          i.archivedAlongWithCompany,
        ]),
      ).toEqual([
        [atInitech.id, "Initech", true, true],
        [interaction.id, "Globex", false, false],
      ]);
      expect(page.items[1]).toMatchObject({
        contactPersons: [{ id: maria.id, firstName: "Maria", lastName: "Schmidt" }],
        users: [{ id: t.ada.id }],
        version: 2,
      });

      const second = archivedInteractionPageSchema.parse(
        (await asAdmin("GET", "/archived/interactions?limit=1&offset=1")).json(),
      );
      expect(second).toMatchObject({ total: 2, items: [{ id: interaction.id }] });
      const ada = await call("GET", "/archived/interactions");
      expect(ada.statusCode).toBe(200);
      expect(ada.json()).toEqual({ items: [], total: 0 });
    });
  });
});
