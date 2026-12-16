import { historyPageSchema, interactionSchema, isProblem, problemSchema } from "@customcrm/shared";
import type { HistoryPage, Interaction } from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { BEN, interactionsBed, MINUTE, MISSING_ID, NOW } from "./interactions-bed.ts";
import { signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/** Editing an Interaction (#50): everything but its Company, by a User who took part, with History. */
describe.runIf(url)("Editing Interactions", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague, createCompany, createContactPerson, logBody, logged, invalidPaths } = t;
  function edit(id: string, body: object): Promise<LightMyRequestResponse> {
    return call("PATCH", `/interactions/${id}`, body);
  }

  async function edited(id: string, body: object): Promise<Interaction> {
    const res = await edit(id, body);
    expect(res.statusCode).toBe(200);
    return interactionSchema.parse(res.json());
  }

  it("reads one Interaction; 404 if there is no such one", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const interaction = await logged(globex.id, logBody(maria));

    const res = await call("GET", `/interactions/${interaction.id}`);
    expect(res.statusCode).toBe(200);
    expect(interactionSchema.parse(res.json())).toEqual(interaction);
    expect((await call("GET", `/interactions/${MISSING_ID}`)).statusCode).toBe(404);
  });

  it("edits each field but the Company, one at a time, with a new version each time", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const tom = await createContactPerson(globex.id, "Tom", "Meier");
    const ben = await colleague();
    let interaction = await logged(globex.id, logBody(maria));
    const twoHoursAgo = new Date(NOW.getTime() - 120 * MINUTE).toISOString();

    const steps: [object, Partial<Interaction>][] = [
      [{ kind: "meeting" }, { kind: "meeting" }],
      [{ direction: "incoming" }, { direction: "incoming" }],
      [{ outcome: "not-reached" }, { outcome: "not-reached" }],
      [{ happenedAt: twoHoursAgo }, { happenedAt: twoHoursAgo }],
      [{ summary: "  Rescheduled.  " }, { summary: "Rescheduled." }],
      [{ summary: "   " }, { summary: null }],
      [
        { contactPersonIds: [tom.id, maria.id] },
        {
          contactPersons: [
            { id: tom.id, firstName: "Tom", lastName: "Meier", archived: false, movedAway: false },
            {
              id: maria.id,
              firstName: "Maria",
              lastName: "Schmidt",
              archived: false,
              movedAway: false,
            },
          ],
        },
      ],
      [
        { userIds: [ben.id] },
        { users: [{ id: ben.id, displayName: "Ben Bauer", deactivated: false }] },
      ],
    ];
    for (const [body, expected] of steps) {
      const before = interaction;
      interaction = await edited(interaction.id, { ...body, version: before.version });
      expect(interaction).toEqual({
        ...before,
        ...expected,
        version: before.version + 1,
        updatedAt: interaction.updatedAt,
      });
    }

    // Ada no longer took part, so only Ben can edit it from here on.
    expect(
      (await call("GET", `/interactions/${interaction.id}`)).json<Interaction>(),
    ).toMatchObject({ version: 9, users: [{ id: ben.id }] });
  });

  it("checks an edit as it checks logging", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const maria = await createContactPerson(globex.id);
    const peter = await createContactPerson(initech.id, "Peter", "Gibbons");
    const zoe = await colleague({ ...BEN, entraObjectId: "zoe", displayName: "Zoe Zimmer" });
    await t.deactivate(zoe);
    const interaction = await logged(globex.id, logBody(maria));

    const res = await edit(interaction.id, {
      version: 1,
      contactPersonIds: [maria.id, peter.id],
      userIds: [t.ada.id, zoe.id],
      happenedAt: new Date(NOW.getTime() + 1000).toISOString(),
    });
    expect(res.statusCode).toBe(400);
    const problem = problemSchema.parse(res.json());
    if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
    expect(problem.errors).toEqual([
      { path: "/contactPersonIds/1", message: "Peter Gibbons doesn't work for Globex." },
      { path: "/userIds/1", message: "Zoe Zimmer no longer has access." },
      {
        path: "/happenedAt",
        message: "An Interaction can't be in the future. Log it once it has happened.",
      },
    ]);
    expect(
      invalidPaths(await edit(interaction.id, { version: 1, kind: "letter", userIds: [] })),
    ).toEqual(["/kind", "/userIds"]);
    expect(invalidPaths(await edit(interaction.id, { kind: "meeting" }))).toEqual(["/version"]);
    // Nothing was changed.
    expect((await call("GET", `/interactions/${interaction.id}`)).json()).toEqual(interaction);
  });

  it("can't move an Interaction to another Company", async () => {
    // The Company isn't a field of an edit: naming it makes the body invalid as a whole.
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const maria = await createContactPerson(globex.id);
    const interaction = await logged(globex.id, logBody(maria));

    expect(invalidPaths(await edit(interaction.id, { version: 1, companyId: initech.id }))).toEqual(
      ["/"],
    );
    expect(
      invalidPaths(await edit(interaction.id, { version: 1, company: { id: initech.id } })),
    ).toEqual(["/"]);
    expect((await call("GET", `/interactions/${interaction.id}`)).json()).toEqual(interaction);
  });

  it("keeps people named who were archived, moved or Deactivated since", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const maria = await createContactPerson(globex.id);
    const tom = await createContactPerson(globex.id, "Tom", "Meier");
    const ben = await colleague();
    const interaction = await logged(
      globex.id,
      logBody(maria, { contactPersonIds: [maria.id, tom.id], userIds: [t.ada.id, ben.id] }),
    );
    // Tom moves to Initech, Maria is archived, and Ben is Deactivated.
    expect(
      (await call("PATCH", `/contact-persons/${tom.id}`, { companyId: initech.id, version: 1 }))
        .statusCode,
    ).toBe(200);
    await t.asAdmin(`/contact-persons/${maria.id}/archive`, { version: 1 });
    await t.deactivate(ben);

    // Correcting the kind, the web app sends everyone still named: they may stay.
    const after = await edited(interaction.id, {
      version: 1,
      kind: "meeting",
      contactPersonIds: [maria.id, tom.id],
      userIds: [t.ada.id, ben.id],
    });
    expect(after.contactPersons.map((cp) => cp.id).sort()).toEqual([maria.id, tom.id].sort());
    expect(after.users.map((user) => user.id).sort()).toEqual([t.ada.id, ben.id].sort());
  });

  it("answers 403 to a User who didn't take part, and 409 to a stale version", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const ben = await colleague();
    const interaction = await logged(globex.id, logBody(maria, { userIds: [ben.id] }));

    // Ada logged it, but only Ben took part.
    const refused = await edit(interaction.id, { version: 1, kind: "meeting" });
    expect(refused.statusCode).toBe(403);
    expect(problemSchema.parse(refused.json()).type).toBe(
      "urn:customcrm:problem:not-a-participant",
    );

    t.cookies = await signIn(t.app, BEN);
    await edited(interaction.id, { version: 1, kind: "meeting" });
    const stale = await edit(interaction.id, { version: 1, kind: "email" });
    expect(stale.statusCode).toBe(409);
    expect(problemSchema.parse(stale.json()).type).toBe("urn:customcrm:problem:stale-version");
    expect(
      (await call("GET", `/interactions/${interaction.id}`)).json<Interaction>(),
    ).toMatchObject({ kind: "meeting", version: 2 });

    expect((await edit(MISSING_ID, { version: 1, kind: "email" })).statusCode).toBe(404);
  });

  it("answers 409, not a failure, to the loser of two edits made at once", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const interaction = await logged(globex.id, logBody(maria));

    for (let round = 0; round < 5; round++) {
      const { version } = (
        await call("GET", `/interactions/${interaction.id}`)
      ).json<Interaction>();
      const answers = await Promise.all([
        edit(interaction.id, { version, summary: `A ${String(round)}` }),
        edit(interaction.id, { version, summary: `B ${String(round)}` }),
      ]);
      expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    }
  });

  it("answers 404 for an Interaction of an archived Company", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const interaction = await logged(globex.id, logBody(maria));
    await t.asAdmin(`/companies/${globex.id}/archive`, { version: 1 });

    expect((await call("GET", `/interactions/${interaction.id}`)).statusCode).toBe(404);
    expect((await edit(interaction.id, { version: 1, kind: "email" })).statusCode).toBe(404);
  });

  describe("History", () => {
    async function history(id: string, query = ""): Promise<HistoryPage> {
      const res = await call("GET", `/interactions/${id}/history${query}`);
      expect(res.statusCode).toBe(200);
      return historyPageSchema.parse(res.json());
    }

    it("starts with who logged it and everything it was logged with, people by name", async () => {
      const globex = await createCompany();
      const maria = await createContactPerson(globex.id);
      const tom = await createContactPerson(globex.id, "Tom", "Meier");
      const ben = await colleague();
      const interaction = await logged(
        globex.id,
        logBody(maria, {
          contactPersonIds: [maria.id, tom.id],
          userIds: [ben.id, t.ada.id],
          summary: "Talked about the renewal.",
        }),
      );

      const page = await history(interaction.id);
      expect(page.total).toBe(1);
      // The id and the time of the entry are checked by the schema the page was parsed with.
      expect(page.items).toMatchObject([
        {
          kind: "created",
          author: { id: t.ada.id, displayName: "Ada Lovelace", deactivated: false },
          changes: [
            { field: "kind", old: null, new: "call" },
            { field: "direction", old: null, new: "outgoing" },
            { field: "outcome", old: null, new: "reached" },
            { field: "happenedAt", old: null, new: "2026-12-09T13:00:00.000Z" },
            { field: "summary", old: null, new: "Talked about the renewal." },
            { field: "contactPersons", old: null, new: "Tom Meier" },
            { field: "contactPersons", old: null, new: "Maria Schmidt" },
            { field: "users", old: null, new: "Ada Lovelace" },
            { field: "users", old: null, new: "Ben Bauer" },
          ],
          alongWithCompany: null,
          note: null,
          contactPersons: [],
        },
      ]);
    });

    it("is no change to the Company or its Contact persons", async () => {
      const globex = await createCompany();
      const maria = await createContactPerson(globex.id);
      await logged(globex.id, logBody(maria));

      for (const path of [`/companies/${globex.id}`, `/contact-persons/${maria.id}`]) {
        const res = await call("GET", `${path}/history`);
        expect(historyPageSchema.parse(res.json()).items.map((entry) => entry.kind)).toEqual([
          "created",
        ]);
      }
    });

    it("records each edit, by whom, with old and new values and who was added or removed", async () => {
      const globex = await createCompany();
      const maria = await createContactPerson(globex.id);
      const tom = await createContactPerson(globex.id, "Tom", "Meier");
      const ben = await colleague();
      const interaction = await logged(
        globex.id,
        logBody(maria, { summary: "Talked.", userIds: [t.ada.id, ben.id] }),
      );

      t.cookies = await signIn(t.app, BEN);
      await edited(interaction.id, {
        version: 1,
        kind: "meeting",
        happenedAt: "2026-12-09T11:00:00.000Z",
        summary: "",
        contactPersonIds: [tom.id],
        userIds: [ben.id],
      });
      await edited(interaction.id, { version: 2, outcome: "not-reached" });

      const page = await history(interaction.id);
      expect(page.items.map((entry) => entry.kind)).toEqual(["edited", "edited", "created"]);
      expect(page.items[0]).toMatchObject({
        author: { id: ben.id, displayName: "Ben Bauer" },
        changes: [{ field: "outcome", old: "reached", new: "not-reached" }],
      });
      expect(page.items[1]?.changes).toEqual([
        { field: "kind", old: "call", new: "meeting" },
        { field: "happenedAt", old: "2026-12-09T13:00:00.000Z", new: "2026-12-09T11:00:00.000Z" },
        { field: "summary", old: "Talked.", new: null },
        { field: "contactPersons", old: "Maria Schmidt", new: null },
        { field: "contactPersons", old: null, new: "Tom Meier" },
        { field: "users", old: "Ada Lovelace", new: null },
      ]);
    });

    it("records nothing for an edit that changes nothing, or one that fails", async () => {
      const globex = await createCompany();
      const maria = await createContactPerson(globex.id);
      await colleague();
      const interaction = await logged(globex.id, logBody(maria));

      // The same values, the moment written in another time zone, and the people in another order.
      const same = await edited(interaction.id, {
        version: 1,
        kind: "call",
        happenedAt: "2026-12-09T14:00:00+01:00",
        summary: "  ",
        contactPersonIds: [maria.id, maria.id],
        userIds: [t.ada.id],
      });
      expect(same).toEqual(interaction);

      // Refused: invalid, stale, and by a User who didn't take part.
      expect((await edit(interaction.id, { version: 1, userIds: [MISSING_ID] })).statusCode).toBe(
        400,
      );
      expect((await edit(interaction.id, { version: 7, kind: "email" })).statusCode).toBe(409);
      t.cookies = await signIn(t.app, BEN);
      expect((await edit(interaction.id, { version: 1, kind: "email" })).statusCode).toBe(403);

      // Nothing was recorded. Ben, who didn't take part, reads it too.
      expect((await history(interaction.id)).items.map((entry) => entry.kind)).toEqual(["created"]);
    });

    it("lists newest first, in pages, since History started; 404 for no such Interaction", async () => {
      const globex = await createCompany();
      const maria = await createContactPerson(globex.id);
      const interaction = await logged(globex.id, logBody(maria));
      for (const [version, kind] of [
        [1, "meeting"],
        [2, "email"],
        [3, "other"],
      ] as const) {
        await edited(interaction.id, { version, kind });
      }

      const all = await history(interaction.id);
      expect(all.total).toBe(4);
      expect(all.items.map((entry) => entry.changes[0]?.new)).toEqual([
        "other",
        "email",
        "meeting",
        "call",
      ]);
      const second = await history(interaction.id, "?limit=2&offset=2");
      expect(second.total).toBe(4);
      expect(second.items.map((entry) => entry.changes[0]?.new)).toEqual(["meeting", "call"]);
      // History of Interactions started with the migration that brought it.
      const { rows } = await sql<{ applied_at: Date }>`
        select applied_at from schema_migrations where name = '0008_interaction_history.sql'
      `.execute(t.db);
      expect(all.startsAt).toBe(rows[0]?.applied_at.toISOString());

      expect((await call("GET", `/interactions/${MISSING_ID}/history`)).statusCode).toBe(404);
    });

    it("can't be changed or removed, even straight in the database", async () => {
      const globex = await createCompany();
      const maria = await createContactPerson(globex.id);
      const interaction = await logged(globex.id, logBody(maria));

      await expect(
        sql`update history_entries set kind = 'edited' where interaction_id is not null`.execute(
          t.db,
        ),
      ).rejects.toThrow(/cannot be changed or removed/);
      await expect(
        sql`delete from history_entries where interaction_id is not null`.execute(t.db),
      ).rejects.toThrow(/cannot be changed or removed/);
      // An entry still belongs to exactly one record.
      await expect(
        sql`
          insert into history_entries (company_id, interaction_id, kind, user_id)
          values (${globex.id}, ${interaction.id}, 'edited', ${t.ada.id})
        `.execute(t.db),
      ).rejects.toThrow(/history_entries_one_record_check/);
      expect((await history(interaction.id)).items.map((entry) => entry.kind)).toEqual(["created"]);
    });
  });
});
