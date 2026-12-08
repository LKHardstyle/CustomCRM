import { isProblem, problemSchema, type Problem, type SessionStatus } from "@customcrm/shared";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { SESSION_COOKIE } from "../src/auth/guard.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, devSignIn, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();
const ANY_ID = "00000000-0000-4000-8000-000000000000";

describe.runIf(url)("sign-in and sessions", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createMigratedSchema(url ?? ""));
    app = await buildApp({
      env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true },
      db,
    });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });
  beforeEach(async () => {
    await sql`truncate sessions, users, contact_persons, companies`.execute(db);
  });

  describe("without a session", () => {
    it.each([
      ["GET", "/api/companies"],
      ["POST", "/api/companies"],
      ["GET", `/api/companies/${ANY_ID}`],
      ["PATCH", `/api/companies/${ANY_ID}`],
      ["POST", `/api/companies/${ANY_ID}/archive`],
      ["GET", `/api/companies/${ANY_ID}/contact-persons`],
      ["POST", `/api/companies/${ANY_ID}/contact-persons`],
      ["GET", `/api/contact-persons/${ANY_ID}`],
      ["PATCH", `/api/contact-persons/${ANY_ID}`],
      ["POST", `/api/contact-persons/${ANY_ID}/archive`],
      ["GET", "/api/auth/me"],
    ] as const)("answers %s %s with 401", async (method, path) => {
      // With the CSRF header, so it is the missing session that is refused.
      const res = await app.inject({ method, url: path, headers: CSRF });
      expect(res.statusCode).toBe(401);
      expect(res.headers["content-type"]).toContain("application/problem+json");
      expect(res.json<Problem>()).toMatchObject({ status: 401, title: "Unauthorized" });
    });

    it("keeps health open", async () => {
      expect((await app.inject({ method: "GET", url: "/api/health/live" })).statusCode).toBe(200);
      expect((await app.inject({ method: "GET", url: "/api/health/ready" })).statusCode).toBe(200);
    });
  });

  describe("development sign-in", () => {
    it("signs in as the chosen fake User and Role", async () => {
      const cookie = await signIn(app, { ...ADA, role: "admin" });

      const me = await app.inject({ method: "GET", url: "/api/auth/me", cookies: cookie });
      expect(me.statusCode).toBe(200);
      expect(me.json<SessionStatus>().user).toMatchObject({
        displayName: "Ada Lovelace",
        email: "ada@example.com",
        role: "admin",
      });

      const companies = await app.inject({
        method: "GET",
        url: "/api/companies",
        cookies: cookie,
      });
      expect(companies.statusCode).toBe(200);
    });

    it("sets an httpOnly, SameSite=Lax cookie holding only an opaque ID", async () => {
      const res = await devSignIn(app, ADA);
      const sessionCookie = res.cookies.find((c) => c.name === SESSION_COOKIE);
      expect(sessionCookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
      expect(sessionCookie?.secure).toBeFalsy();
      expect(sessionCookie?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(res.json<SessionStatus>().user.displayName).toBe("Ada Lovelace");
    });

    it("recognises the same User by their Entra ID when their email and Role change", async () => {
      const first = await devSignIn(app, ADA);
      const second = await devSignIn(app, {
        ...ADA,
        email: "ada.king@example.com",
        role: "admin",
      });
      const before = first.json<SessionStatus>().user;
      const after = second.json<SessionStatus>().user;
      expect(after.id).toBe(before.id);
      expect(after).toMatchObject({ email: "ada.king@example.com", role: "admin" });
    });

    it("rejects an invalid fake User", async () => {
      const res = await devSignIn(app, { ...ADA, email: "not-an-email", role: "owner" });
      expect(res.statusCode).toBe(400);
      const problem = problemSchema.parse(res.json());
      if (!isProblem(problem, "invalid-request")) throw new Error(`Got ${problem.type}`);
      expect(problem.errors.map((e) => e.path).sort()).toEqual(["/email", "/role"]);
    });
  });

  describe("sign-out", () => {
    it("ends only this device's session and clears its cookie", async () => {
      const laptop = await signIn(app);
      const desktop = await signIn(app);

      const res = await app.inject({
        method: "POST",
        url: "/api/auth/sign-out",
        headers: CSRF,
        cookies: laptop,
      });
      expect(res.statusCode).toBe(204);
      const cleared = res.cookies.find((c) => c.name === SESSION_COOKIE);
      expect(cleared?.value).toBe("");
      expect(cleared?.expires?.getTime()).toBeLessThan(Date.now());

      const me = (cookies: Record<string, string>) =>
        app.inject({ method: "GET", url: "/api/auth/me", cookies });
      expect((await me(laptop)).statusCode).toBe(401);
      expect((await me(desktop)).statusCode).toBe(200);
    });

    it("succeeds without a session", async () => {
      const res = await app.inject({ method: "POST", url: "/api/auth/sign-out", headers: CSRF });
      expect(res.statusCode).toBe(204);
    });
  });

  describe("cross-site request forgery", () => {
    it("refuses data-changing requests without the CSRF header, even when signed in", async () => {
      const cookies = await signIn(app);
      const res = await app.inject({
        method: "POST",
        url: "/api/companies",
        cookies,
        payload: { name: "Acme GmbH" },
      });
      expect(res.statusCode).toBe(403);
      expect(res.headers["content-type"]).toContain("application/problem+json");

      const list = await app.inject({ method: "GET", url: "/api/companies", cookies });
      expect(list.json<{ total: number }>().total).toBe(0);
    });

    it("refuses a development sign-in without the CSRF header", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/dev-sign-in",
        payload: ADA,
      });
      expect(res.statusCode).toBe(403);
      expect(res.cookies).toEqual([]);
    });

    it("accepts data-changing requests that carry it", async () => {
      const cookies = await signIn(app);
      const res = await app.inject({
        method: "POST",
        url: "/api/companies",
        headers: CSRF,
        cookies,
        payload: { name: "Acme GmbH" },
      });
      expect(res.statusCode).toBe(201);
    });
  });

  describe("return path", () => {
    const start = (returnTo: string) =>
      app.inject({
        method: "GET",
        url: `/api/auth/sign-in?${new URLSearchParams({ returnTo }).toString()}`,
      });

    it("sends the User to sign in and keeps the page they asked for", async () => {
      const res = await start(`/companies/${ANY_ID}?tab=people`);
      expect(res.statusCode).toBe(302);
      const location = new URL(res.headers.location ?? "", "http://crm.example");
      expect(location.pathname).toBe("/dev-sign-in");
      expect(location.searchParams.get("returnTo")).toBe(`/companies/${ANY_ID}?tab=people`);
    });

    it.each(["https://evil.example/", "//evil.example/", "/\\evil.example"])(
      "replaces the off-site return path %s with the start page",
      async (returnTo) => {
        const res = await start(returnTo);
        const location = new URL(res.headers.location ?? "", "http://crm.example");
        expect(location.searchParams.get("returnTo")).toBe("/");
      },
    );
  });
});

describe.runIf(url)("development sign-in", () => {
  let app: FastifyInstance;
  let cleanup: () => Promise<void>;

  async function start(env: { NODE_ENV: "development" | "production"; DEV_SIGN_IN: boolean }) {
    const schema = await createMigratedSchema(url ?? "");
    cleanup = schema.cleanup;
    app = await buildApp({ env: { LOG_LEVEL: "silent", ...env }, db: schema.db });
  }
  afterEach(async () => {
    await app.close();
    await cleanup();
  });

  it("does not exist when switched off", async () => {
    await start({ NODE_ENV: "development", DEV_SIGN_IN: false });
    expect((await devSignIn(app, ADA)).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/auth/sign-in" })).statusCode).toBe(503);
  });

  it("never exists in production, even if the switch reaches the app", async () => {
    await start({ NODE_ENV: "production", DEV_SIGN_IN: true });
    expect((await devSignIn(app, ADA)).statusCode).toBe(404);
  });

  it("sends the session cookie over HTTPS only in production", async () => {
    await start({ NODE_ENV: "production", DEV_SIGN_IN: false });
    const res = await app.inject({ method: "POST", url: "/api/auth/sign-out", headers: CSRF });
    expect(res.cookies.find((c) => c.name === SESSION_COOKIE)).toMatchObject({
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    });
  });
});
