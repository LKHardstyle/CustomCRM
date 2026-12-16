import {
  interactionPageSchema,
  interactionSchema,
  isProblem,
  problemSchema,
  type Company,
  type ContactPerson,
  type DevSignIn,
  type Interaction,
  type InteractionPage,
  type User,
} from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, resetDatabase, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();
const MISSING_ID = "00000000-0000-4000-8000-000000000000";
/** The server's clock in these tests. */
const NOW = new Date("2026-12-09T14:00:00.000Z");
const MINUTE = 60_000;

const BEN: DevSignIn = {
  entraObjectId: "6f1c2c1e-0000-4000-8000-000000000be1",
  displayName: "Ben Bauer",
  email: "ben@example.com",
  role: "member",
};

describe.runIf(url)("Interactions API", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;
  let now: Date;
  let cookies: Record<string, string>;
  /** The signed-in User (Ada, a Member). */
  let ada: User;

  beforeAll(async () => {
    ({ db, cleanup } = await createMigratedSchema(url ?? ""));
    app = await buildApp({
      env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true },
      db,
      clock: () => now,
    });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });
  beforeEach(async () => {
    await resetDatabase(db);
    now = NOW;
    // Any User may log and read Interactions: these tests sign in as a Member.
    cookies = await signIn(app, ADA);
    ada = await me(cookies);
  });

  async function me(as: Record<string, string>): Promise<User> {
    const res = await app.inject({ method: "GET", url: "/api/auth/me", cookies: as });
    expect(res.statusCode).toBe(200);
    return res.json<{ user: User }>().user;
  }

  /** Signs in another User, so they exist, and returns them. */
  async function colleague(user: DevSignIn = BEN): Promise<User> {
    return me(await signIn(app, user));
  }

  function call(
    method: "GET" | "POST" | "PATCH",
    path: string,
    payload?: object,
  ): Promise<LightMyRequestResponse> {
    return app.inject({
      method,
      url: `/api${path}`,
      headers: CSRF,
      cookies,
      ...(payload === undefined ? {} : { payload }),
    });
  }

  async function createCompany(name = "Globex"): Promise<Company> {
    const res = await call("POST", "/companies", { name });
    expect(res.statusCode).toBe(201);
    return res.json<Company>();
  }

  async function createContactPerson(
    companyId: string,
    firstName = "Maria",
    lastName = "Schmidt",
  ): Promise<ContactPerson> {
    const res = await call("POST", `/companies/${companyId}/contact-persons`, {
      firstName,
      lastName,
    });
    expect(res.statusCode).toBe(201);
    return res.json<ContactPerson>();
  }

  /** What every test logs unless it says otherwise: a reached outgoing Call, an hour ago. */
  function logBody(contactPerson: ContactPerson, extra: object = {}): object {
    return {
      contactPersonIds: [contactPerson.id],
      userIds: [ada.id],
      kind: "call",
      direction: "outgoing",
      outcome: "reached",
      happenedAt: new Date(NOW.getTime() - 60 * MINUTE).toISOString(),
      ...extra,
    };
  }

  function log(companyId: string, body: object): Promise<LightMyRequestResponse> {
    return call("POST", `/companies/${companyId}/interactions`, body);
  }

  async function logged(companyId: string, body: object): Promise<Interaction> {
    const res = await log(companyId, body);
    expect(res.statusCode).toBe(201);
    return interactionSchema.parse(res.json());
  }

  async function list(path: string): Promise<InteractionPage> {
    const res = await call("GET", path);
    expect(res.statusCode).toBe(200);
    return interactionPageSchema.parse(res.json());
  }

  /** The field paths of a 400 problem. */
  function invalidPaths(res: LightMyRequestResponse): string[] {
    expect(res.statusCode).toBe(400);
    const problem = problemSchema.parse(res.json());
    if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
    return problem.errors.map((error) => error.path).sort();
  }

  it("logs a Call on a Company and lists it there, naming everyone in it", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);

    const interaction = await logged(
      globex.id,
      logBody(maria, { summary: "  Talked about the renewal.  " }),
    );
    expect(interaction).toMatchObject({
      company: { id: globex.id, name: "Globex" },
      contactPersons: [
        {
          id: maria.id,
          firstName: "Maria",
          lastName: "Schmidt",
          archived: false,
          movedAway: false,
        },
      ],
      users: [{ id: ada.id, displayName: "Ada Lovelace", deactivated: false }],
      kind: "call",
      direction: "outgoing",
      outcome: "reached",
      happenedAt: "2026-12-09T13:00:00.000Z",
      summary: "Talked about the renewal.",
      version: 1,
    });

    expect(await list(`/companies/${globex.id}/interactions`)).toEqual({
      items: [interaction],
      total: 1,
    });
  });

  it("logs every kind, direction and outcome", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const combinations = (["call", "meeting", "email", "other"] as const).flatMap((kind) =>
      (["outgoing", "incoming"] as const).flatMap((direction) =>
        (["reached", "not-reached"] as const).map((outcome) => ({ kind, direction, outcome })),
      ),
    );

    for (const facts of combinations) {
      expect(await logged(globex.id, logBody(maria, facts))).toMatchObject(facts);
    }

    const res = await log(globex.id, logBody(maria, { kind: "letter", outcome: "maybe" }));
    expect(invalidPaths(res)).toEqual(["/kind", "/outcome"]);
  });

  it("logs one Interaction for several Contact persons and Users, each named once", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const tom = await createContactPerson(globex.id, "Tom", "Meier");
    const ben = await colleague();

    const interaction = await logged(
      globex.id,
      logBody(maria, {
        kind: "meeting",
        contactPersonIds: [tom.id, maria.id, tom.id],
        userIds: [ben.id, ada.id],
      }),
    );
    expect(interaction.contactPersons.map((cp) => cp.lastName)).toEqual(["Meier", "Schmidt"]);
    expect(interaction.users.map((user) => user.displayName)).toEqual([
      "Ada Lovelace",
      "Ben Bauer",
    ]);
    // Counted once for both Users, and once for each Contact person.
    expect((await list(`/companies/${globex.id}/interactions`)).total).toBe(1);
    expect((await list(`/contact-persons/${tom.id}/interactions`)).items).toEqual([interaction]);
    expect((await list(`/contact-persons/${maria.id}/interactions`)).items).toEqual([interaction]);
  });

  it("names any number of Contact persons in one Interaction", async () => {
    const globex = await createCompany();
    const many: ContactPerson[] = [];
    for (let i = 0; i < 51; i++) {
      many.push(await createContactPerson(globex.id, "Maria", `Schmidt ${String(i)}`));
    }
    const [first] = many;
    if (first === undefined) throw new Error("No Contact persons");

    const interaction = await logged(
      globex.id,
      logBody(first, { kind: "meeting", contactPersonIds: many.map((cp) => cp.id) }),
    );
    expect(interaction.contactPersons).toHaveLength(51);
  });

  it("lets a User log an Interaction they didn't take part in", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const ben = await colleague();

    const interaction = await logged(globex.id, logBody(maria, { userIds: [ben.id] }));
    expect(interaction.users).toEqual([
      { id: ben.id, displayName: "Ben Bauer", deactivated: false },
    ]);
  });

  it("answers 404 for a Company that doesn't exist or is archived", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    expect((await log(MISSING_ID, logBody(maria))).statusCode).toBe(404);
    expect((await call("GET", `/companies/${MISSING_ID}/interactions`)).statusCode).toBe(404);

    await logged(globex.id, logBody(maria));
    const admin = await signIn(app, { ...ADA, entraObjectId: "admin", role: "admin" });
    const archived = await app.inject({
      method: "POST",
      url: `/api/companies/${globex.id}/archive`,
      headers: CSRF,
      cookies: admin,
      payload: { version: 1 },
    });
    expect(archived.statusCode).toBe(204);

    expect((await log(globex.id, logBody(maria))).statusCode).toBe(404);
    expect((await call("GET", `/companies/${globex.id}/interactions`)).statusCode).toBe(404);
  });

  it("refuses Contact persons who are archived or don't work for the Company, naming them", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const maria = await createContactPerson(globex.id);
    const peter = await createContactPerson(initech.id, "Peter", "Gibbons");
    const tom = await createContactPerson(globex.id, "Tom", "Meier");
    const admin = await signIn(app, { ...ADA, entraObjectId: "admin", role: "admin" });
    await app.inject({
      method: "POST",
      url: `/api/contact-persons/${tom.id}/archive`,
      headers: CSRF,
      cookies: admin,
      payload: { version: 1 },
    });

    const res = await log(
      globex.id,
      logBody(maria, { contactPersonIds: [maria.id, peter.id, tom.id, MISSING_ID] }),
    );
    expect(res.statusCode).toBe(400);
    const problem = problemSchema.parse(res.json());
    if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
    expect(problem.errors).toEqual([
      { path: "/contactPersonIds/1", message: "Peter Gibbons doesn't work for Globex." },
      { path: "/contactPersonIds/2", message: "Tom Meier has been archived." },
      { path: "/contactPersonIds/3", message: "There is no such Contact person." },
    ]);
    expect((await list(`/companies/${globex.id}/interactions`)).total).toBe(0);
  });

  it("refuses Users who are Deactivated, naming them", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const ben = await colleague();
    await db.updateTable("users").set({ deactivated_at: NOW }).where("id", "=", ben.id).execute();

    const res = await log(globex.id, logBody(maria, { userIds: [ada.id, ben.id, MISSING_ID] }));
    expect(res.statusCode).toBe(400);
    const problem = problemSchema.parse(res.json());
    if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
    expect(problem.errors).toEqual([
      { path: "/userIds/1", message: "Ben Bauer no longer has access." },
      { path: "/userIds/2", message: "There is no such User." },
    ]);
  });

  it("needs at least one Contact person and one User", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const res = await log(globex.id, logBody(maria, { contactPersonIds: [], userIds: [] }));
    expect(invalidPaths(res)).toEqual(["/contactPersonIds", "/userIds"]);
  });

  it("refuses a moment in the future by the server's clock", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);

    const future = await log(
      globex.id,
      logBody(maria, { happenedAt: new Date(NOW.getTime() + 1000).toISOString() }),
    );
    expect(invalidPaths(future)).toEqual(["/happenedAt"]);

    // Right now is not the future, whatever time zone the moment is written in.
    expect(
      (await logged(globex.id, logBody(maria, { happenedAt: "2026-12-09T15:00:00+01:00" })))
        .happenedAt,
    ).toBe(NOW.toISOString());

    // The same moment is fine once the server's clock has passed it.
    now = new Date(NOW.getTime() + MINUTE);
    await logged(
      globex.id,
      logBody(maria, { happenedAt: new Date(NOW.getTime() + 1000).toISOString() }),
    );

    expect(invalidPaths(await log(globex.id, logBody(maria, { happenedAt: "yesterday" })))).toEqual(
      ["/happenedAt"],
    );
  });

  it("keeps a summary of up to 5,000 characters, trimmed; a blank one is none", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);

    const longest = "x".repeat(5000);
    expect((await logged(globex.id, logBody(maria, { summary: ` ${longest} ` }))).summary).toBe(
      longest,
    );
    expect(invalidPaths(await log(globex.id, logBody(maria, { summary: `${longest}x` })))).toEqual([
      "/summary",
    ]);
    // Characters as people count them: an emoji is one, however it is encoded.
    const emoji = "👍".repeat(5000);
    expect((await logged(globex.id, logBody(maria, { summary: emoji }))).summary).toBe(emoji);
    expect(invalidPaths(await log(globex.id, logBody(maria, { summary: `${emoji}👍` })))).toEqual([
      "/summary",
    ]);
    expect((await logged(globex.id, logBody(maria, { summary: "   " }))).summary).toBeNull();
    expect((await logged(globex.id, logBody(maria))).summary).toBeNull();
  });

  it("stays with its Company after a Contact person moves, and still lists on their page", async () => {
    const globex = await createCompany();
    const initech = await createCompany("Initech");
    const maria = await createContactPerson(globex.id);
    const before = await logged(globex.id, logBody(maria));

    const moved = await call("PATCH", `/contact-persons/${maria.id}`, {
      companyId: initech.id,
      version: maria.version,
    });
    expect(moved.statusCode).toBe(200);

    // She is still named on it, marked as moved away.
    expect((await list(`/companies/${globex.id}/interactions`)).items).toEqual([
      {
        ...before,
        contactPersons: [
          {
            id: maria.id,
            firstName: "Maria",
            lastName: "Schmidt",
            archived: false,
            movedAway: true,
          },
        ],
      },
    ]);
    expect((await list(`/companies/${initech.id}/interactions`)).items).toEqual([]);
    expect((await list(`/contact-persons/${maria.id}/interactions`)).items).toEqual([
      expect.objectContaining({ id: before.id, company: { id: globex.id, name: "Globex" } }),
    ]);

    // From now on she can only be part of Initech's Interactions.
    const refused = await log(globex.id, logBody(maria));
    expect(invalidPaths(refused)).toEqual(["/contactPersonIds/0"]);
    await logged(initech.id, logBody(maria));
    expect((await list(`/contact-persons/${maria.id}/interactions`)).total).toBe(2);
  });

  it("keeps naming people archived or Deactivated since, marked as such", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const tom = await createContactPerson(globex.id, "Tom", "Meier");
    const ben = await colleague();
    await logged(
      globex.id,
      logBody(maria, { contactPersonIds: [maria.id, tom.id], userIds: [ada.id, ben.id] }),
    );

    const admin = await signIn(app, { ...ADA, entraObjectId: "admin", role: "admin" });
    await app.inject({
      method: "POST",
      url: `/api/contact-persons/${tom.id}/archive`,
      headers: CSRF,
      cookies: admin,
      payload: { version: 1 },
    });
    await db.updateTable("users").set({ deactivated_at: NOW }).where("id", "=", ben.id).execute();

    const [interaction] = (await list(`/companies/${globex.id}/interactions`)).items;
    expect(interaction?.contactPersons).toEqual([
      { id: tom.id, firstName: "Tom", lastName: "Meier", archived: true, movedAway: false },
      { id: maria.id, firstName: "Maria", lastName: "Schmidt", archived: false, movedAway: false },
    ]);
    expect(interaction?.users).toEqual([
      { id: ada.id, displayName: "Ada Lovelace", deactivated: false },
      { id: ben.id, displayName: "Ben Bauer", deactivated: true },
    ]);
    // An archived Contact person's own page, and so their list, is gone.
    expect((await call("GET", `/contact-persons/${tom.id}/interactions`)).statusCode).toBe(404);
  });

  it("lists newest first by the moment each happened, in pages", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * MINUTE).toISOString();
    // Logged out of order: the moment it happened decides, not when it was logged.
    for (const hours of [3, 1, 5, 2, 4]) {
      await logged(globex.id, logBody(maria, { happenedAt: hoursAgo(hours) }));
    }

    for (const path of [`/companies/${globex.id}`, `/contact-persons/${maria.id}`]) {
      const all = await list(`${path}/interactions`);
      expect(all.total).toBe(5);
      expect(all.items.map((i) => i.happenedAt)).toEqual([1, 2, 3, 4, 5].map(hoursAgo));

      const second = await list(`${path}/interactions?limit=2&offset=2`);
      expect(second).toMatchObject({ total: 5 });
      expect(second.items.map((i) => i.happenedAt)).toEqual([hoursAgo(3), hoursAgo(4)]);
    }

    expect(
      invalidPaths(await call("GET", `/companies/${globex.id}/interactions?limit=101`)),
    ).toEqual(["/limit"]);
  });

  it("answers 404 for the Interactions of a Contact person who doesn't exist", async () => {
    expect((await call("GET", `/contact-persons/${MISSING_ID}/interactions`)).statusCode).toBe(404);
  });

  it("lists the active Users who can take part, by name", async () => {
    const ben = await colleague();
    const zoe = await colleague({ ...BEN, entraObjectId: "zoe", displayName: "Zoe Zimmer" });
    await db.updateTable("users").set({ deactivated_at: NOW }).where("id", "=", zoe.id).execute();

    const res = await call("GET", "/users");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      items: [
        { id: ada.id, displayName: "Ada Lovelace", deactivated: false },
        { id: ben.id, displayName: "Ben Bauer", deactivated: false },
      ],
    });
  });
});
