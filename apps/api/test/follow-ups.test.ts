import { followUpSchema, isProblem, problemSchema, type FollowUp } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { followUpHelpers } from "./follow-ups-bed.ts";
import { BEN, interactionsBed, MISSING_ID } from "./interactions-bed.ts";
import { signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/** Planning Follow-ups (#72): at an active Company, from scratch or from an Interaction. */
describe.runIf(url)("Planning Follow-ups", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague, createCompany, createContactPerson, invalidPaths, logBody, logged } = t;
  const { plan, planned } = followUpHelpers(t);

  it("plans one with no Contact persons, for the planning User by default", async () => {
    const globex = await createCompany();

    const followUp = await planned(globex.id, {
      description: "  Send the contract.  ",
      dueDate: "2026-12-11",
    });

    expect(followUp).toEqual({
      id: followUp.id,
      company: { id: globex.id, name: "Globex" },
      contactPersons: [],
      users: [{ id: t.ada.id, displayName: t.ada.displayName, deactivated: false }],
      description: "Send the contract.",
      dueDate: "2026-12-11",
      interaction: null,
      createdBy: { id: t.ada.id, displayName: t.ada.displayName, deactivated: false },
      done: null,
      createdAt: followUp.createdAt,
      updatedAt: followUp.updatedAt,
      version: 1,
    } satisfies FollowUp);
    const res = await call("GET", `/follow-ups/${followUp.id}`);
    expect(res.statusCode).toBe(200);
    expect(followUpSchema.parse(res.json())).toEqual(followUp);
  });

  it("plans one with one or several Contact persons and Users, each named once", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const tom = await createContactPerson(globex.id, "Tom", "Meier");
    const ben = await colleague();

    const one = await planned(globex.id, {
      description: "Call back",
      dueDate: "2026-12-09",
      contactPersonIds: [maria.id],
      userIds: [ben.id],
    });
    expect(one.contactPersons.map((cp) => cp.id)).toEqual([maria.id]);
    expect(one.users.map((user) => user.id)).toEqual([ben.id]);

    const several = await planned(globex.id, {
      description: "Meet both",
      dueDate: "2026-12-09",
      contactPersonIds: [tom.id, maria.id, tom.id],
      userIds: [t.ada.id, ben.id, ben.id],
    });
    // Contact persons by last name, Users by name.
    expect(several.contactPersons).toEqual([
      { id: tom.id, firstName: "Tom", lastName: "Meier", archived: false, movedAway: false },
      { id: maria.id, firstName: "Maria", lastName: "Schmidt", archived: false, movedAway: false },
    ]);
    expect(several.users.map((user) => user.displayName)).toEqual(["Ada Lovelace", "Ben Bauer"]);
  });

  it("copies an Interaction's Contact persons and Users as they are when it is planned", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const ben = await colleague();
    const interaction = await logged(globex.id, logBody(maria, { userIds: [ben.id] }));

    const followUp = await planned(globex.id, {
      description: "Send the offer",
      dueDate: "2026-12-10",
      interactionId: interaction.id,
    });
    expect(followUp.users.map((user) => user.id)).toEqual([ben.id]);
    expect(followUp.contactPersons.map((cp) => cp.id)).toEqual([maria.id]);
    expect(followUp.interaction).toEqual({
      id: interaction.id,
      kind: "call",
      happenedAt: interaction.happenedAt,
      archived: false,
    });

    // Adding Ada to the Interaction afterwards doesn't add her to the Follow-up.
    t.cookies = await signIn(t.app, BEN);
    const res = await call("PATCH", `/interactions/${interaction.id}`, {
      userIds: [ben.id, t.ada.id],
      version: interaction.version,
    });
    expect(res.statusCode).toBe(200);
    const again = followUpSchema.parse((await call("GET", `/follow-ups/${followUp.id}`)).json());
    expect(again.users.map((user) => user.id)).toEqual([ben.id]);
  });

  it("refuses a blank or too long description", async () => {
    const globex = await createCompany();
    for (const description of ["   ", "x".repeat(501)]) {
      expect(invalidPaths(await plan(globex.id, { description, dueDate: "2026-12-10" }))).toEqual([
        "/description",
      ]);
    }
    await planned(globex.id, { description: "x".repeat(500), dueDate: "2026-12-10" });
  });

  it("refuses a due date earlier than the server's UTC date minus one day", async () => {
    const globex = await createCompany();
    // The server's clock says 2026-12-09 (UTC): 2026-12-08 is still today somewhere.
    await planned(globex.id, { description: "Yesterday in UTC", dueDate: "2026-12-08" });
    expect(
      invalidPaths(await plan(globex.id, { description: "Too late", dueDate: "2026-12-07" })),
    ).toEqual(["/dueDate"]);
    expect(
      invalidPaths(await plan(globex.id, { description: "Not a date", dueDate: "2026-02-30" })),
    ).toEqual(["/dueDate"]);
  });

  it("names each Contact person of another Company, archived one and Deactivated User at their place", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const maria = await createContactPerson(globex.id);
    const peter = await createContactPerson(initech.id, "Peter", "Gibbons");
    const tom = await createContactPerson(globex.id, "Tom", "Meier");
    const archive = await t.asAdmin(`/contact-persons/${tom.id}/archive`, { version: tom.version });
    expect(archive.statusCode).toBe(204);
    const ben = await colleague();
    await t.deactivate(ben);

    const res = await plan(globex.id, {
      description: "Call",
      dueDate: "2026-12-10",
      contactPersonIds: [maria.id, peter.id, tom.id, MISSING_ID],
      userIds: [t.ada.id, ben.id],
    });
    expect(res.statusCode).toBe(400);
    const problem = problemSchema.parse(res.json());
    if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
    expect(problem.errors).toEqual([
      { path: "/contactPersonIds/1", message: "Peter Gibbons doesn't work for Globex." },
      { path: "/contactPersonIds/2", message: "Tom Meier has been archived." },
      { path: "/contactPersonIds/3", message: "There is no such Contact person." },
      { path: "/userIds/1", message: "Ben Bauer no longer has access." },
    ]);
  });

  it("refuses a link to an Interaction at another Company, or an archived one", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const peter = await createContactPerson(initech.id, "Peter", "Gibbons");
    const elsewhere = await logged(initech.id, logBody(peter));
    const archivedOne = await logged(initech.id, logBody(peter));
    const archive = await t.asAdmin(`/interactions/${archivedOne.id}/archive`, {
      version: archivedOne.version,
    });
    expect(archive.statusCode).toBe(204);

    for (const interactionId of [elsewhere.id, MISSING_ID]) {
      expect(
        invalidPaths(
          await plan(globex.id, { description: "Call", dueDate: "2026-12-10", interactionId }),
        ),
      ).toEqual(["/interactionId"]);
    }
    expect(
      invalidPaths(
        await plan(initech.id, {
          description: "Call",
          dueDate: "2026-12-10",
          interactionId: archivedOne.id,
        }),
      ),
    ).toEqual(["/interactionId"]);
  });

  it("is 404 at an archived Company, or one that doesn't exist", async () => {
    const globex = await createCompany();
    const archive = await t.asAdmin(`/companies/${globex.id}/archive`, { version: globex.version });
    expect(archive.statusCode).toBe(204);

    for (const id of [globex.id, MISSING_ID]) {
      const res = await plan(id, { description: "Call", dueDate: "2026-12-10" });
      expect(res.statusCode).toBe(404);
      expect(isProblem(problemSchema.parse(res.json()), "not-found")).toBe(true);
    }
  });
});
