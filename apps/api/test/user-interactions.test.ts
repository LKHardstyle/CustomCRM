import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { BEN, interactionsBed, MINUTE, MISSING_ID, NOW } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/** A User's Interactions (#51): those they took part in, for anyone to read. */
describe.runIf(url)("A User's Interactions", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague, createCompany, createContactPerson, logBody, logged, list } = t;

  it("lists an Interaction for each User who took part, and no one else", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const ben = await colleague();
    const zoe = await colleague({ ...BEN, entraObjectId: "zoe", displayName: "Zoe Zimmer" });
    // Ada logs it, but only Ben and Zoe took part.
    const both = await logged(globex.id, logBody(maria, { userIds: [ben.id, zoe.id] }));
    const bensOwn = await logged(
      globex.id,
      logBody(maria, {
        userIds: [ben.id],
        happenedAt: new Date(NOW.getTime() - 120 * MINUTE).toISOString(),
      }),
    );

    expect(await list(`/users/${ben.id}/interactions`)).toEqual({
      items: [both, bensOwn],
      total: 2,
    });
    expect(await list(`/users/${zoe.id}/interactions`)).toEqual({ items: [both], total: 1 });
    expect(await list(`/users/${t.ada.id}/interactions`)).toEqual({ items: [], total: 0 });
  });

  it("lists a Deactivated User's, for any User to read", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const ben = await colleague();
    const interaction = await logged(globex.id, logBody(maria, { userIds: [ben.id] }));
    await t.deactivate(ben);

    const page = await list(`/users/${ben.id}/interactions`);
    expect(page.items.map((i) => i.id)).toEqual([interaction.id]);
    expect(page.items[0]?.users).toEqual([
      { id: ben.id, displayName: "Ben Bauer", deactivated: true },
    ]);
  });

  it("lists newest first by the moment each happened, in pages", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const maria = await createContactPerson(globex.id);
    const peter = await createContactPerson(initech.id, "Peter", "Gibbons");
    const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * MINUTE).toISOString();
    // At two Companies, logged out of order: the moment it happened decides.
    for (const [hours, company, contactPerson] of [
      [3, globex, maria],
      [1, initech, peter],
      [5, globex, maria],
      [2, globex, maria],
      [4, initech, peter],
    ] as const) {
      await logged(company.id, logBody(contactPerson, { happenedAt: hoursAgo(hours) }));
    }

    const path = `/users/${t.ada.id}/interactions`;
    const all = await list(path);
    expect(all.total).toBe(5);
    expect(all.items.map((i) => i.happenedAt)).toEqual([1, 2, 3, 4, 5].map(hoursAgo));
    expect(all.items.map((i) => i.company.name)).toEqual([
      "Initech",
      "Globex",
      "Globex",
      "Initech",
      "Globex",
    ]);

    const second = await list(`${path}?limit=2&offset=2`);
    expect(second.total).toBe(5);
    expect(second.items.map((i) => i.happenedAt)).toEqual([hoursAgo(3), hoursAgo(4)]);
    expect(t.invalidPaths(await call("GET", `${path}?limit=101`))).toEqual(["/limit"]);
  });

  it("leaves out the Interactions of archived Companies", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const maria = await createContactPerson(globex.id);
    const peter = await createContactPerson(initech.id, "Peter", "Gibbons");
    await logged(globex.id, logBody(maria));
    const kept = await logged(initech.id, logBody(peter));
    expect((await t.asAdmin(`/companies/${globex.id}/archive`, { version: 1 })).statusCode).toBe(
      204,
    );

    expect(await list(`/users/${t.ada.id}/interactions`)).toEqual({ items: [kept], total: 1 });
  });

  it("answers 404 for a User who doesn't exist", async () => {
    expect((await call("GET", `/users/${MISSING_ID}/interactions`)).statusCode).toBe(404);
  });

  it("lists every User to choose from, Deactivated ones too when asked, marked as such", async () => {
    const ben = await colleague();
    const zoe = await colleague({ ...BEN, entraObjectId: "zoe", displayName: "Zoe Zimmer" });
    await t.deactivate(ben);

    const everyone = await call("GET", "/users?includeDeactivated=true");
    expect(everyone.statusCode).toBe(200);
    expect(everyone.json()).toEqual({
      items: [
        { id: t.ada.id, displayName: "Ada Lovelace", deactivated: false },
        { id: ben.id, displayName: "Ben Bauer", deactivated: true },
        { id: zoe.id, displayName: "Zoe Zimmer", deactivated: false },
      ],
    });
    // By default, only those who can take part in an Interaction.
    for (const query of ["", "?includeDeactivated=false"]) {
      expect((await call("GET", `/users${query}`)).json()).toEqual({
        items: [
          { id: t.ada.id, displayName: "Ada Lovelace", deactivated: false },
          { id: zoe.id, displayName: "Zoe Zimmer", deactivated: false },
        ],
      });
    }
    expect(t.invalidPaths(await call("GET", "/users?includeDeactivated=yes"))).toEqual([
      "/includeDeactivated",
    ]);
  });
});
