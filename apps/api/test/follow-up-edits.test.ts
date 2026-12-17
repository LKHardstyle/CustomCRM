import { isProblem, problemSchema, type DevSignIn, type FollowUp } from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { followUpHelpers } from "./follow-ups-bed.ts";
import { BEN, interactionsBed, MISSING_ID } from "./interactions-bed.ts";
import { ADA, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

const CARL: DevSignIn = {
  entraObjectId: "6f1c2c1e-0000-4000-8000-000000000ca1",
  displayName: "Carl Clark",
  email: "carl@example.com",
  role: "member",
};
const ADMIN: DevSignIn = { ...ADA, entraObjectId: "admin", role: "admin" };

function expectRefused(res: LightMyRequestResponse): void {
  expect(res.statusCode).toBe(403);
  expect(isProblem(problemSchema.parse(res.json()), "cannot-change-follow-up")).toBe(true);
}

/** Editing Follow-ups and marking them Done (#72), by its Users, its Company's Owners and Admins. */
describe.runIf(url)("Editing Follow-ups", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague, createCompany, createContactPerson, invalidPaths, logBody, logged } = t;
  const { edit, edited, history, planned } = followUpHelpers(t);

  /** Signs this User in for the calls that follow. */
  async function as(user: DevSignIn): Promise<void> {
    t.cookies = await signIn(t.app, user);
  }

  it("edits every field but the Company, one at a time, with a new version each time", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const ben = await colleague();
    const interaction = await logged(globex.id, logBody(maria));
    let followUp = await planned(globex.id, { description: "Call", dueDate: "2026-12-10" });

    const steps: [object, Partial<FollowUp>][] = [
      [{ description: " Call again " }, { description: "Call again" }],
      [{ dueDate: "2026-12-20" }, { dueDate: "2026-12-20" }],
      [
        { contactPersonIds: [maria.id] },
        {
          contactPersons: [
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
        { userIds: [t.ada.id, ben.id] },
        {
          users: [
            { id: t.ada.id, displayName: "Ada Lovelace", deactivated: false },
            { id: ben.id, displayName: "Ben Bauer", deactivated: false },
          ],
        },
      ],
      [
        { interactionId: interaction.id },
        {
          interaction: {
            id: interaction.id,
            kind: "call",
            happenedAt: interaction.happenedAt,
            archived: false,
          },
        },
      ],
      [{ interactionId: null }, { interaction: null }],
      [{ contactPersonIds: [] }, { contactPersons: [] }],
    ];
    for (const [body, expected] of steps) {
      const before = followUp;
      followUp = await edited(followUp.id, { ...body, version: before.version });
      expect(followUp).toEqual({
        ...before,
        ...expected,
        version: before.version + 1,
        updatedAt: followUp.updatedAt,
      });
    }
  });

  it("marks it Done, by whom and when, and undoes that", async () => {
    const globex = await createCompany();
    const ben = await colleague();
    const followUp = await planned(globex.id, {
      description: "Call",
      dueDate: "2026-12-10",
      userIds: [t.ada.id, ben.id],
    });

    await as(BEN);
    const done = await edited(followUp.id, { done: true, version: followUp.version });
    expect(done.done).toEqual({
      by: { id: ben.id, displayName: "Ben Bauer", deactivated: false },
      at: expect.any(String) as string,
    });

    // Marking it Done again changes nothing, and keeps who did it.
    await as(ADA);
    expect(await edited(followUp.id, { done: true, version: done.version })).toEqual(done);

    const undone = await edited(followUp.id, { done: false, version: done.version });
    expect(undone.done).toBeNull();
    // Editing is allowed whether or not it is Done.
    const doneAgain = await edited(followUp.id, { done: true, version: undone.version });
    const edits = await edited(followUp.id, { description: "Called", version: doneAgain.version });
    expect(edits.done?.by.id).toBe(t.ada.id);
  });

  it("lets its Users, an Owner of its Company and an Admin edit it and mark it Done", async () => {
    await colleague();
    const carl = await colleague(CARL);
    const ownedRes = await t.asAdmin("/companies", { name: "Globex", ownerIds: [carl.id] });
    expect(ownedRes.statusCode).toBe(201);
    const globex = ownedRes.json<{ id: string }>();
    let followUp = await planned(globex.id, { description: "Call", dueDate: "2026-12-10" });

    for (const user of [ADA, CARL, ADMIN]) {
      await as(user);
      followUp = await edited(followUp.id, {
        description: `Call, says ${user.displayName}`,
        version: followUp.version,
      });
      followUp = await edited(followUp.id, { done: true, version: followUp.version });
      followUp = await edited(followUp.id, { done: false, version: followUp.version });
    }
  });

  it("refuses its creator who isn't on it, and a User of the Interaction it came after", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const ben = await colleague();
    const interaction = await logged(globex.id, logBody(maria, { userIds: [t.ada.id, ben.id] }));
    // Ada plans it for Ben only, after an Interaction both took part in.
    const followUp = await planned(globex.id, {
      description: "Call",
      dueDate: "2026-12-10",
      userIds: [ben.id],
      interactionId: interaction.id,
    });

    expectRefused(await edit(followUp.id, { description: "Mine", version: 1 }));
    expectRefused(await edit(followUp.id, { done: true, version: 1 }));
    // Whatever version it sends: it couldn't edit at any version.
    expectRefused(await edit(followUp.id, { done: true, version: 99 }));
    await colleague(CARL);
    await as(CARL);
    expectRefused(await edit(followUp.id, { done: true, version: 1 }));
  });

  it("takes the right to edit from a User who takes themselves off it", async () => {
    const globex = await createCompany();
    const ben = await colleague();
    const followUp = await planned(globex.id, { description: "Call", dueDate: "2026-12-10" });

    const handedOver = await edited(followUp.id, { userIds: [ben.id], version: followUp.version });
    expectRefused(await edit(followUp.id, { done: true, version: handedOver.version }));
  });

  it("answers 409 to a stale version, and 404 to a missing Follow-up", async () => {
    const globex = await createCompany();
    const followUp = await planned(globex.id, { description: "Call", dueDate: "2026-12-10" });
    await edited(followUp.id, { done: true, version: followUp.version });

    const res = await edit(followUp.id, { description: "Late", version: followUp.version });
    expect(res.statusCode).toBe(409);
    expect(isProblem(problemSchema.parse(res.json()), "stale-version")).toBe(true);
    expect((await edit(MISSING_ID, { done: true, version: 1 })).statusCode).toBe(404);
  });

  it("writes nothing for an edit that changes nothing", async () => {
    const globex = await createCompany();
    const followUp = await planned(globex.id, { description: "Call", dueDate: "2026-12-10" });

    const same = await edited(followUp.id, {
      description: "Call",
      dueDate: "2026-12-10",
      userIds: [t.ada.id],
      contactPersonIds: [],
      interactionId: null,
      done: false,
      version: followUp.version,
    });
    expect(same).toEqual(followUp);
    expect((await history(followUp.id)).total).toBe(1);
  });

  it("keeps a passed due date that is left unchanged, but refuses changing to one", async () => {
    const globex = await createCompany();
    const followUp = await planned(globex.id, { description: "Call", dueDate: "2026-12-10" });
    // Time passes: the day it was due on is long gone.
    await t.db
      .updateTable("follow_ups")
      .set({ due_on: "2026-11-01" })
      .where("id", "=", followUp.id)
      .execute();

    const kept = await edited(followUp.id, {
      description: "Call, late",
      dueDate: "2026-11-01",
      version: followUp.version,
    });
    expect(kept.dueDate).toBe("2026-11-01");
    expect(
      invalidPaths(await edit(followUp.id, { dueDate: "2026-11-02", version: kept.version })),
    ).toEqual(["/dueDate"]);
  });

  it("keeps people who were archived, moved or Deactivated since, shown marked", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const maria = await createContactPerson(globex.id);
    const tom = await createContactPerson(globex.id, "Tom", "Meier");
    const ben = await colleague();
    const followUp = await planned(globex.id, {
      description: "Call",
      dueDate: "2026-12-10",
      contactPersonIds: [maria.id, tom.id],
      userIds: [t.ada.id, ben.id],
    });

    const archive = await t.asAdmin(`/contact-persons/${tom.id}/archive`, { version: tom.version });
    expect(archive.statusCode).toBe(204);
    const moved = await call("PATCH", `/contact-persons/${maria.id}`, {
      companyId: initech.id,
      version: maria.version,
    });
    expect(moved.statusCode).toBe(200);
    await t.deactivate(ben);

    const kept = await edited(followUp.id, {
      description: "Call, still",
      contactPersonIds: [maria.id, tom.id],
      userIds: [t.ada.id, ben.id],
      version: followUp.version,
    });
    expect(kept.contactPersons).toEqual([
      { id: tom.id, firstName: "Tom", lastName: "Meier", archived: true, movedAway: false },
      { id: maria.id, firstName: "Maria", lastName: "Schmidt", archived: false, movedAway: true },
    ]);
    expect(kept.users).toContainEqual({ id: ben.id, displayName: "Ben Bauer", deactivated: true });

    // Anyone newly added must be active, and work for its Company.
    const peter = await createContactPerson(initech.id, "Peter", "Gibbons");
    expect(
      invalidPaths(
        await edit(followUp.id, {
          contactPersonIds: [maria.id, tom.id, peter.id],
          version: kept.version,
        }),
      ),
    ).toEqual(["/contactPersonIds/2"]);
  });

  it("keeps a link to an Interaction archived since, but refuses a new link to one", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const first = await logged(globex.id, logBody(maria));
    const second = await logged(globex.id, logBody(maria));
    const followUp = await planned(globex.id, {
      description: "Call",
      dueDate: "2026-12-10",
      interactionId: first.id,
    });
    for (const interaction of [first, second]) {
      const res = await t.asAdmin(`/interactions/${interaction.id}/archive`, {
        version: interaction.version,
      });
      expect(res.statusCode).toBe(204);
    }

    const kept = await edited(followUp.id, {
      description: "Call, still",
      interactionId: first.id,
      version: followUp.version,
    });
    expect(kept.interaction).toMatchObject({ id: first.id, archived: true });
    expect(
      invalidPaths(await edit(followUp.id, { interactionId: second.id, version: kept.version })),
    ).toEqual(["/interactionId"]);
  });

  it("lists each change in its History, people one by one, and who changed Done", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const tom = await createContactPerson(globex.id, "Tom", "Meier");
    const ben = await colleague();
    const interaction = await logged(globex.id, logBody(maria));
    const followUp = await planned(globex.id, {
      description: "Call",
      dueDate: "2026-12-10",
      contactPersonIds: [maria.id],
      interactionId: interaction.id,
    });
    const changed = await edited(followUp.id, {
      description: "Meet",
      dueDate: "2026-12-12",
      contactPersonIds: [tom.id],
      userIds: [t.ada.id, ben.id],
      interactionId: null,
      version: followUp.version,
    });
    await as(BEN);
    await edited(followUp.id, { done: true, version: changed.version });

    const { items, total } = await history(followUp.id);
    expect(total).toBe(3);
    expect(items.map((entry) => [entry.kind, entry.author?.displayName, entry.changes])).toEqual([
      ["edited", "Ben Bauer", [{ field: "done", old: "false", new: "true" }]],
      [
        "edited",
        "Ada Lovelace",
        [
          { field: "description", old: "Call", new: "Meet" },
          { field: "dueDate", old: "2026-12-10", new: "2026-12-12" },
          { field: "interactionId", old: interaction.id, new: null },
          { field: "contactPersons", old: "Maria Schmidt", new: null },
          { field: "contactPersons", old: null, new: "Tom Meier" },
          { field: "users", old: null, new: "Ben Bauer" },
        ],
      ],
      [
        "created",
        "Ada Lovelace",
        [
          { field: "description", old: null, new: "Call" },
          { field: "dueDate", old: null, new: "2026-12-10" },
          { field: "interactionId", old: null, new: interaction.id },
          { field: "contactPersons", old: null, new: "Maria Schmidt" },
          { field: "users", old: null, new: "Ada Lovelace" },
        ],
      ],
    ]);
  });

  it("leaves the History of its Company, Contact persons and Interaction alone", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const interaction = await logged(globex.id, logBody(maria));
    const before = await Promise.all(
      [
        `/companies/${globex.id}/history`,
        `/contact-persons/${maria.id}/history`,
        `/interactions/${interaction.id}/history`,
      ].map(async (path) => (await call("GET", path)).json<{ total: number }>().total),
    );

    await planned(globex.id, {
      description: "Call",
      dueDate: "2026-12-10",
      interactionId: interaction.id,
    });
    const after = await Promise.all(
      [
        `/companies/${globex.id}/history`,
        `/contact-persons/${maria.id}/history`,
        `/interactions/${interaction.id}/history`,
      ].map(async (path) => (await call("GET", path)).json<{ total: number }>().total),
    );
    expect(after).toEqual(before);
  });
});
