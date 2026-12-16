import { followUpCountSchema } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { followUpHelpers } from "./follow-ups-bed.ts";
import { BEN, interactionsBed, MISSING_ID } from "./interactions-bed.ts";
import { signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/** Lists of Follow-ups and the navigation count (#72). */
describe.runIf(url)("Follow-up lists", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague, createCompany, createContactPerson, logBody, logged } = t;
  const { edited, followUps, planned } = followUpHelpers(t);

  async function count(today: string): Promise<number> {
    const res = await call("GET", `/follow-ups/count?today=${today}`);
    expect(res.statusCode).toBe(200);
    return followUpCountSchema.parse(res.json()).count;
  }

  it("lists a User's oldest due first, not Done by default, Done ones on request", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const ben = await colleague();
    const later = await planned(globex.id, { description: "Later", dueDate: "2026-12-20" });
    const soon = await planned(initech.id, { description: "Soon", dueDate: "2026-12-10" });
    const sameDay = await planned(globex.id, { description: "Same day", dueDate: "2026-12-10" });
    const done = await planned(globex.id, { description: "Done", dueDate: "2026-12-09" });
    await edited(done.id, { done: true, version: done.version });
    // Planned by Ada for Ben only: not hers.
    await planned(globex.id, { description: "Ben's", dueDate: "2026-12-09", userIds: [ben.id] });

    const mine = await followUps(`/users/${t.ada.id}/follow-ups`);
    expect(mine.items.map((f) => f.description)).toEqual(["Soon", "Same day", "Later"]);
    expect(mine.total).toBe(3);
    expect(mine.items.map((f) => f.id)).toEqual([soon.id, sameDay.id, later.id]);

    const all = await followUps(`/users/${t.ada.id}/follow-ups?includeDone=true`);
    expect(all.items.map((f) => f.description)).toEqual(["Done", "Soon", "Same day", "Later"]);

    const paged = await followUps(`/users/${t.ada.id}/follow-ups?limit=1&offset=1`);
    expect(paged).toMatchObject({ total: 3, items: [{ id: sameDay.id }] });
    expect((await call("GET", `/users/${MISSING_ID}/follow-ups`)).statusCode).toBe(404);
  });

  it("keeps a Deactivated User's in their list, and leaves out those at archived Companies", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const ben = await colleague();
    await planned(globex.id, { description: "Ben's", dueDate: "2026-12-10", userIds: [ben.id] });
    await planned(initech.id, { description: "Gone", dueDate: "2026-12-10", userIds: [ben.id] });
    const archive = await t.asAdmin(`/companies/${initech.id}/archive`, {
      version: initech.version,
    });
    expect(archive.statusCode).toBe(204);
    await t.deactivate(ben);

    const bens = await followUps(`/users/${ben.id}/follow-ups`);
    expect(bens.items.map((f) => f.description)).toEqual(["Ben's"]);
  });

  it("lists a Company's, a Contact person's and an Interaction's", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const maria = await createContactPerson(globex.id);
    const interaction = await logged(globex.id, logBody(maria));
    const withMaria = await planned(globex.id, {
      description: "With Maria",
      dueDate: "2026-12-15",
      contactPersonIds: [maria.id],
      interactionId: interaction.id,
    });
    const alone = await planned(globex.id, { description: "Alone", dueDate: "2026-12-11" });
    await planned(initech.id, { description: "Elsewhere", dueDate: "2026-12-11" });
    const doneOne = await planned(globex.id, {
      description: "Done",
      dueDate: "2026-12-12",
      contactPersonIds: [maria.id],
      interactionId: interaction.id,
    });
    await edited(doneOne.id, { done: true, version: doneOne.version });

    const company = await followUps(`/companies/${globex.id}/follow-ups`);
    expect(company.items.map((f) => f.id)).toEqual([alone.id, withMaria.id]);
    const companyAll = await followUps(`/companies/${globex.id}/follow-ups?includeDone=true`);
    expect(companyAll.items.map((f) => f.id)).toEqual([alone.id, doneOne.id, withMaria.id]);

    const person = await followUps(`/contact-persons/${maria.id}/follow-ups`);
    expect(person.items.map((f) => f.id)).toEqual([withMaria.id]);
    const personAll = await followUps(`/contact-persons/${maria.id}/follow-ups?includeDone=true`);
    expect(personAll.items.map((f) => f.id)).toEqual([doneOne.id, withMaria.id]);

    const after = await followUps(`/interactions/${interaction.id}/follow-ups?includeDone=true`);
    expect(after.items.map((f) => f.id)).toEqual([doneOne.id, withMaria.id]);

    for (const path of [
      `/companies/${MISSING_ID}/follow-ups`,
      `/contact-persons/${MISSING_ID}/follow-ups`,
      `/interactions/${MISSING_ID}/follow-ups`,
    ]) {
      expect((await call("GET", path)).statusCode).toBe(404);
    }
  });

  it("counts the signed-in User's not Done, due on or before the given date", async () => {
    const globex = await createCompany();
    const ben = await colleague();
    await planned(globex.id, { description: "Overdue", dueDate: "2026-12-08" });
    await planned(globex.id, { description: "Today", dueDate: "2026-12-09" });
    await planned(globex.id, { description: "Tomorrow", dueDate: "2026-12-10" });
    const done = await planned(globex.id, { description: "Done", dueDate: "2026-12-08" });
    await edited(done.id, { done: true, version: done.version });
    await planned(globex.id, { description: "Ben's", dueDate: "2026-12-08", userIds: [ben.id] });

    // Ada's browser says what day it is: the count follows it, not the server's clock.
    expect(await count("2026-12-08")).toBe(1);
    expect(await count("2026-12-09")).toBe(2);
    expect(await count("2026-12-10")).toBe(3);

    t.cookies = await signIn(t.app, BEN);
    expect(await count("2026-12-09")).toBe(1);

    expect((await call("GET", "/follow-ups/count")).statusCode).toBe(400);
    expect((await call("GET", "/follow-ups/count?today=yesterday")).statusCode).toBe(400);
  });
});
