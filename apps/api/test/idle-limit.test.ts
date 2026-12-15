import { IDLE_EXPIRES_IN_HEADER, type Problem, type SessionStatus } from "@customcrm/shared";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, resetDatabase, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();
const MINUTE = 60_000;
const SIGNED_IN_AT = new Date("2026-12-07T08:00:00Z");

describe.runIf(url)("idle limit, over HTTP", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;
  let now: Date;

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
    now = SIGNED_IN_AT;
  });
  afterEach(() => {
    now = SIGNED_IN_AT;
  });

  const at = (minutes: number, seconds = 0): void => {
    now = new Date(SIGNED_IN_AT.getTime() + minutes * MINUTE + seconds * 1000);
  };
  const companies = (cookies: Record<string, string>) =>
    app.inject({ method: "GET", url: "/api/companies", cookies });
  const me = (cookies: Record<string, string>) =>
    app.inject({ method: "GET", url: "/api/auth/me", cookies });

  // The idle limit itself is tested at the Session module (sessions.test.ts); these tests cover
  // which requests count as activity and what the browser is told.

  it("answers 401 to a session idle for more than 60 minutes", async () => {
    const cookies = await signIn(app);
    at(60, 1);
    const res = await companies(cookies);
    expect(res.statusCode).toBe(401);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.json<Problem>()).toMatchObject({ status: 401, title: "Unauthorized" });
  });

  it("counts a refused request by a signed-in User as activity", async () => {
    const cookies = await signIn(app);
    at(50);
    const missing = await app.inject({
      method: "GET",
      url: "/api/companies/00000000-0000-4000-8000-000000000000",
      cookies,
    });
    expect(missing.statusCode).toBe(404);
    at(100);
    expect((await companies(cookies)).statusCode).toBe(200);
  });

  it("reports the full idle limit right after signing in", async () => {
    const cookies = await signIn(app);
    expect((await me(cookies)).json<SessionStatus>().idleExpiresInSeconds).toBe(3600);
  });

  it("doesn't count asking who is signed in as activity", async () => {
    const cookies = await signIn(app);
    at(59);
    const res = await me(cookies);
    expect(res.json<SessionStatus>().idleExpiresInSeconds).toBe(60);
    at(60, 1);
    expect((await me(cookies)).statusCode).toBe(401);
  });

  describe("the time left, on every answer to an active session", () => {
    const timeLeft = (res: { headers: Record<string, unknown> }) =>
      res.headers[IDLE_EXPIRES_IN_HEADER];

    it("is the full idle limit after a request that counts as activity", async () => {
      const cookies = await signIn(app);
      at(20);
      expect(timeLeft(await companies(cookies))).toBe("3600");
    });

    it("isn't moved by asking who is signed in", async () => {
      const cookies = await signIn(app);
      at(45, 30);
      const res = await me(cookies);
      expect(timeLeft(res)).toBe(String(14 * 60 + 30));
      expect(res.json<SessionStatus>().idleExpiresInSeconds).toBe(14 * 60 + 30);
    });

    it("comes with refused requests too", async () => {
      const cookies = await signIn(app);
      at(10);
      const missing = await app.inject({
        method: "GET",
        url: "/api/companies/00000000-0000-4000-8000-000000000000",
        cookies,
      });
      expect(missing.statusCode).toBe(404);
      expect(timeLeft(missing)).toBe("3600");

      // Ada is a Member, not an Owner, and archiving needs an Admin or an Owner.
      const created = await app.inject({
        method: "POST",
        url: "/api/companies",
        headers: CSRF,
        cookies,
        payload: { name: "Globex" },
      });
      expect(created.statusCode).toBe(201);
      const archive = await app.inject({
        method: "POST",
        url: `/api/companies/${created.json<{ id: string }>().id}/archive`,
        headers: CSRF,
        cookies,
        payload: { version: 1 },
      });
      expect(archive.statusCode).toBe(403);
      expect(timeLeft(archive)).toBe("3600");

      const invalid = await app.inject({
        method: "POST",
        url: "/api/companies",
        headers: CSRF,
        cookies,
        payload: {},
      });
      expect(invalid.statusCode).toBe(400);
      expect(timeLeft(invalid)).toBe("3600");
    });

    it("never comes without an active session", async () => {
      const cookies = await signIn(app, ADA);
      expect(
        timeLeft(await app.inject({ method: "GET", url: "/api/health/ready" })),
      ).toBeUndefined();
      expect(timeLeft(await companies({}))).toBeUndefined();
      const noCsrf = await app.inject({
        method: "POST",
        url: "/api/companies",
        cookies,
        payload: {},
      });
      expect(noCsrf.statusCode).toBe(403);
      expect(timeLeft(noCsrf)).toBeUndefined();
      at(60, 1);
      expect(timeLeft(await companies(cookies))).toBeUndefined();
    });
  });
});
