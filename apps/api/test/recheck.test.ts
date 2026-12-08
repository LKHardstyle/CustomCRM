import {
  IDLE_EXPIRES_IN_HEADER,
  type Company,
  type Problem,
  type SessionStatus,
} from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EntraUnavailable } from "../src/auth/entra.ts";
import { SESSION_COOKIE } from "../src/auth/guard.ts";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, testDatabaseUrl } from "./db.ts";
import { CSRF } from "./sign-in.ts";
import {
  ADMIN_GROUP,
  CRM_GROUP,
  entraSignIn,
  entraSignInFor,
  FakeEntra,
  GRACE,
} from "./fake-entra.ts";

const url = testDatabaseUrl();
const MINUTE = 60_000;
const SIGNED_IN_AT = new Date("2026-12-07T09:00:00Z");

describe.runIf(url)("10-minute recheck with Entra, over HTTP", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;
  let fake: FakeEntra;
  let now: Date;

  beforeAll(async () => {
    ({ db, cleanup } = await createMigratedSchema(url ?? ""));
  });
  afterAll(async () => {
    await cleanup();
  });
  beforeEach(async () => {
    await sql`truncate sessions, users, contact_persons, companies`.execute(db);
    fake = new FakeEntra();
    now = SIGNED_IN_AT;
    app = await buildApp({
      env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: false },
      db,
      entra: entraSignInFor(fake),
      clock: () => now,
    });
  });
  afterEach(async () => {
    await app.close();
  });

  const at = (minutes: number, seconds = 0): void => {
    now = new Date(SIGNED_IN_AT.getTime() + minutes * MINUTE + seconds * 1000);
  };
  const companies = (cookies: Record<string, string>) =>
    app.inject({ method: "GET", url: "/api/companies", cookies });

  function sessionOf(res: LightMyRequestResponse): Record<string, string> {
    const session = res.cookies.find((c) => c.name === SESSION_COOKIE);
    if (session === undefined) throw new Error("No session cookie was set");
    return { [SESSION_COOKIE]: session.value };
  }

  // The recheck's behaviour is tested at the Session module (sessions.test.ts); these tests
  // cover how its outcomes reach the browser.

  it("applies a Role changed in Entra to the very request that rechecks", async () => {
    const cookies = sessionOf(await entraSignIn(app, fake));
    fake.next = { ...GRACE, groupIds: [CRM_GROUP, ADMIN_GROUP] };
    const archive = async (name: string) => {
      const created = await app.inject({
        method: "POST",
        url: "/api/companies",
        headers: CSRF,
        cookies,
        payload: { name },
      });
      expect(created.statusCode).toBe(201);
      return app.inject({
        method: "POST",
        url: `/api/companies/${created.json<Company>().id}/archive`,
        headers: CSRF,
        cookies,
        payload: { version: 1 },
      });
    };

    at(10);
    expect((await archive("Before GmbH")).statusCode).toBe(403);
    at(10, 1);
    expect((await archive("After GmbH")).statusCode).toBe(204);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", cookies });
    expect(me.json<SessionStatus>().user.role).toBe("admin");
  });

  it("answers 503 while Entra can't be reached, without showing why", async () => {
    const cookies = sessionOf(await entraSignIn(app, fake));
    at(10, 1);
    fake.recheckAnswer = new EntraUnavailable("connect ECONNREFUSED login.example");
    const res = await companies(cookies);
    expect(res.statusCode).toBe(503);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.json<Problem>()).toMatchObject({ status: 503, title: "Service Unavailable" });
    expect(res.body).not.toContain("ECONNREFUSED");
    // The session couldn't be confirmed, so the time left isn't reported.
    expect(res.headers[IDLE_EXPIRES_IN_HEADER]).toBeUndefined();
  });

  it("answers 401 once the recheck has ended the session", async () => {
    const cookies = sessionOf(await entraSignIn(app, fake));
    at(10, 1);
    fake.recheckAnswer = "lost";
    const res = await companies(cookies);
    expect(res.statusCode).toBe(401);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.json<Problem>()).toMatchObject({ status: 401, title: "Unauthorized" });
  });
});
