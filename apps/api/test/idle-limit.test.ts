import type { Problem, SessionStatus } from "@customcrm/shared";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, testDatabaseUrl } from "./db.ts";
import { signIn } from "./sign-in.ts";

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
    await sql`truncate sessions, users, employees, companies`.execute(db);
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
});
