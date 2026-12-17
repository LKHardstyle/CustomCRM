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
  type Relationship,
  type User,
} from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, resetDatabase } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

export const MISSING_ID = "00000000-0000-4000-8000-000000000000";
/** The server's clock in these tests. */
export const NOW = new Date("2026-12-09T14:00:00.000Z");
export const MINUTE = 60_000;

export const BEN: DevSignIn = {
  entraObjectId: "6f1c2c1e-0000-4000-8000-000000000be1",
  displayName: "Ben Bauer",
  email: "ben@example.com",
  role: "member",
};

/** A test file's app over HTTP, against its own migrated schema, with the helpers its tests use. */
export interface InteractionsBed {
  readonly app: FastifyInstance;
  readonly db: Db;
  /** The signed-in User: Ada, a Member, unless a test signs in as someone else. */
  readonly ada: User;
  /** The session cookie every call sends. */
  cookies: Record<string, string>;
  /** The server's clock now: NOW, unless a test moved it with `travelTo`. */
  readonly now: Date;
  /** Moves the server's clock to this moment, for the rest of the test. */
  travelTo: (moment: Date) => void;
  call: (
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    payload?: object,
  ) => Promise<LightMyRequestResponse>;
  /** Signs another User in, so they exist, and returns them. */
  colleague: (user?: DevSignIn) => Promise<User>;
  /** Calls a route as a signed-in Admin, with POST unless another method is given. */
  asAdmin: (
    path: string,
    payload?: object,
    method?: "POST" | "PATCH" | "PUT" | "DELETE",
  ) => Promise<LightMyRequestResponse>;
  deactivate: (user: User) => Promise<void>;
  createCompany: (name?: string) => Promise<Company>;
  /**
   * Gives the Company these Relationships as set by hand. No route sets them any more (ADR 0007);
   * this stands for the values Companies had from before Deals and Contracts.
   */
  setByHand: (companyId: string, relationships: readonly Relationship[]) => Promise<void>;
  createContactPerson: (
    companyId: string,
    firstName?: string,
    lastName?: string,
  ) => Promise<ContactPerson>;
  /** What every test logs unless it says otherwise: a reached outgoing Call by Ada, an hour ago. */
  logBody: (contactPerson: ContactPerson, extra?: object) => object;
  logged: (companyId: string, body: object) => Promise<Interaction>;
  list: (path: string) => Promise<InteractionPage>;
  /** The field paths of a 400 problem. */
  invalidPaths: (res: LightMyRequestResponse) => string[];
}

/**
 * Builds the app once for the file, with the server's clock at NOW (each test may move it), and empties the database and
 * signs Ada in before each test. Each file gets its own app, and so its own rate limit.
 */
export function interactionsBed(url: string): InteractionsBed {
  let app: FastifyInstance | undefined;
  let db: Db | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  let ada: User | undefined;
  let now = NOW;

  const theApp = (): FastifyInstance => {
    if (app === undefined) throw new Error("The app is not built yet");
    return app;
  };

  async function me(as: Record<string, string>): Promise<User> {
    const res = await theApp().inject({ method: "GET", url: "/api/auth/me", cookies: as });
    expect(res.statusCode).toBe(200);
    return res.json<{ user: User }>().user;
  }

  const bed: InteractionsBed = {
    get app() {
      return theApp();
    },
    get db() {
      if (db === undefined) throw new Error("The database is not ready yet");
      return db;
    },
    get ada() {
      if (ada === undefined) throw new Error("Ada is not signed in yet");
      return ada;
    },
    cookies: {},
    get now() {
      return now;
    },
    travelTo: (moment) => {
      now = moment;
    },

    call: (method, path, payload) =>
      theApp().inject({
        method,
        url: `/api${path}`,
        headers: CSRF,
        cookies: bed.cookies,
        ...(payload === undefined ? {} : { payload }),
      }),
    colleague: async (user = BEN) => me(await signIn(theApp(), user)),
    asAdmin: async (path, payload, method = "POST") =>
      theApp().inject({
        method,
        url: `/api${path}`,
        headers: CSRF,
        cookies: await signIn(theApp(), { ...ADA, entraObjectId: "admin", role: "admin" }),
        ...(payload === undefined ? {} : { payload }),
      }),
    deactivate: async (user) => {
      await bed.db
        .updateTable("users")
        .set({ deactivated_at: NOW })
        .where("id", "=", user.id)
        .execute();
    },
    createCompany: async (name = "Globex") => {
      const res = await bed.call("POST", "/companies", { name });
      expect(res.statusCode).toBe(201);
      return res.json<Company>();
    },
    setByHand: async (companyId, relationships) => {
      if (relationships.length === 0) return;
      await bed.db
        .insertInto("company_relationships")
        .values(
          relationships.map((relationship) => ({
            company_id: companyId,
            relationship,
            set_by_hand: true,
          })),
        )
        .execute();
    },
    createContactPerson: async (companyId, firstName = "Maria", lastName = "Schmidt") => {
      const res = await bed.call("POST", `/companies/${companyId}/contact-persons`, {
        firstName,
        lastName,
      });
      expect(res.statusCode).toBe(201);
      return res.json<ContactPerson>();
    },
    logBody: (contactPerson, extra = {}) => ({
      contactPersonIds: [contactPerson.id],
      userIds: [bed.ada.id],
      kind: "call",
      direction: "outgoing",
      outcome: "reached",
      happenedAt: new Date(NOW.getTime() - 60 * MINUTE).toISOString(),
      ...extra,
    }),
    logged: async (companyId, body) => {
      const res = await bed.call("POST", `/companies/${companyId}/interactions`, body);
      expect(res.statusCode).toBe(201);
      return interactionSchema.parse(res.json());
    },
    list: async (path) => {
      const res = await bed.call("GET", path);
      expect(res.statusCode).toBe(200);
      return interactionPageSchema.parse(res.json());
    },
    invalidPaths: (res) => {
      expect(res.statusCode).toBe(400);
      const problem = problemSchema.parse(res.json());
      if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
      return problem.errors.map((error) => error.path).sort();
    },
  };

  beforeAll(async () => {
    ({ db, cleanup } = await createMigratedSchema(url));
    app = await buildApp({
      env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true },
      db,
      clock: () => now,
    });
  });
  afterAll(async () => {
    await app?.close();
    await cleanup?.();
  });
  beforeEach(async () => {
    now = NOW;
    await resetDatabase(bed.db);
    bed.cookies = await signIn(theApp(), ADA);
    ada = await me(bed.cookies);
  });

  return bed;
}
