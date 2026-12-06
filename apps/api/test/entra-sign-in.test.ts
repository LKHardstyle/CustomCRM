import type { SessionStatus } from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { sql } from "kysely";
import { Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EntraRejected, EntraUnavailable } from "../src/auth/entra.ts";
import { SESSION_COOKIE } from "../src/auth/guard.ts";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, testDatabaseUrl } from "./db.ts";
import {
  ADMIN_GROUP,
  callback,
  CRM_GROUP,
  entraSignIn,
  entraSignInFor,
  FAKE_AUTHORIZE_URL,
  FakeEntra,
  GRACE,
  jarOf,
  OTHER_GROUP,
  startSignIn,
} from "./fake-entra.ts";

const url = testDatabaseUrl();
const SIGN_IN_COOKIE = "crm_sign_in";

describe.runIf(url)("sign-in through Entra ID", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;
  let fake: FakeEntra;
  let now: Date;
  let logs: string[];

  beforeAll(async () => {
    ({ db, cleanup } = await createMigratedSchema(url ?? ""));
  });
  afterAll(async () => {
    await cleanup();
  });
  beforeEach(async () => {
    await sql`truncate sessions, users, employees, companies`.execute(db);
    fake = new FakeEntra();
    now = new Date("2026-12-07T09:00:00Z");
    logs = [];
    app = await buildApp({
      env: { LOG_LEVEL: "info", NODE_ENV: "test", DEV_SIGN_IN: false },
      db,
      entra: entraSignInFor(fake),
      clock: () => now,
      logStream: new Writable({
        write(chunk: Buffer, _encoding, done) {
          logs.push(chunk.toString());
          done();
        },
      }),
    });
  });
  afterEach(async () => {
    await app.close();
  });

  const me = (cookies: Record<string, string>) =>
    app.inject({ method: "GET", url: "/api/auth/me", cookies });

  function sessionOf(res: LightMyRequestResponse): Record<string, string> {
    const session = res.cookies.find((c) => c.name === SESSION_COOKIE);
    if (session === undefined) throw new Error("No session cookie was set");
    return { [SESSION_COOKIE]: session.value };
  }

  async function userCount(): Promise<number> {
    const row = await db
      .selectFrom("users")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .executeTakeFirstOrThrow();
    return Number(row.n);
  }

  describe("starting sign-in", () => {
    it("sends the User to Entra with a short-lived, httpOnly cookie binding the sign-in to this browser", async () => {
      const { res, state } = await startSignIn(app, "/companies");
      expect(res.statusCode).toBe(302);
      expect(res.headers.location?.startsWith(FAKE_AUTHORIZE_URL)).toBe(true);
      expect(state).not.toBe("");

      const cookie = res.cookies.find((c) => c.name === SIGN_IN_COOKIE);
      expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/api/auth" });
      expect(cookie?.maxAge).toBeLessThanOrEqual(600);
      // The cookie is sealed: neither the state nor the PKCE verifier can be read from it.
      expect(cookie?.value).not.toContain(state);
    });

    it("does not offer the development sign-in page when Entra is configured", async () => {
      const { res } = await startSignIn(app);
      expect(res.headers.location).not.toContain("/dev-sign-in");
    });

    it("answers 503 when Entra can't be reached", async () => {
      fake.beginSignIn = () => Promise.reject(new EntraUnavailable("down"));
      const res = await app.inject({ method: "GET", url: "/api/auth/sign-in" });
      expect(res.statusCode).toBe(503);
      expect(res.headers["content-type"]).toContain("application/problem+json");
    });
  });

  describe("completing sign-in", () => {
    it("signs in a CRM-group member as a Member and returns to the page they asked for", async () => {
      const res = await entraSignIn(app, fake, GRACE, "/companies?search=acme");
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe("/companies?search=acme");

      const session = await me(sessionOf(res));
      expect(session.statusCode).toBe(200);
      expect(session.json<SessionStatus>().user).toMatchObject({
        displayName: "Grace Hopper",
        email: "grace@example.com",
        role: "member",
      });
    });

    it("makes a User in both groups an Admin", async () => {
      const res = await entraSignIn(app, fake, {
        ...GRACE,
        groupIds: [OTHER_GROUP, CRM_GROUP, ADMIN_GROUP],
      });
      expect((await me(sessionOf(res))).json<SessionStatus>().user.role).toBe("admin");
    });

    it("clears the sign-in cookie", async () => {
      const res = await entraSignIn(app, fake);
      const cleared = res.cookies.find((c) => c.name === SIGN_IN_COOKIE);
      expect(cleared?.value).toBe("");
    });

    it("sets the session cookie httpOnly and SameSite=Lax", async () => {
      const res = await entraSignIn(app, fake);
      expect(res.cookies.find((c) => c.name === SESSION_COOKIE)).toMatchObject({
        httpOnly: true,
        sameSite: "Lax",
        path: "/",
      });
    });

    it("keeps the same User when their email changes, and refreshes name and email", async () => {
      const first = await me(sessionOf(await entraSignIn(app, fake)));
      const second = await me(
        sessionOf(
          await entraSignIn(app, fake, {
            ...GRACE,
            displayName: "Grace B. Hopper",
            email: "grace.hopper@example.com",
          }),
        ),
      );
      const before = first.json<SessionStatus>().user;
      const after = second.json<SessionStatus>().user;
      expect(after.id).toBe(before.id);
      expect(after).toMatchObject({
        displayName: "Grace B. Hopper",
        email: "grace.hopper@example.com",
      });
    });

    it("stores the refresh token encrypted, and never shows it or the session ID", async () => {
      const res = await entraSignIn(app, fake);
      const refreshToken = fake.refreshTokens.at(-1) ?? "";
      const sessionId = sessionOf(res)[SESSION_COOKIE] ?? "";

      const rows = await db.selectFrom("sessions").select("refresh_token_encrypted").execute();
      expect(rows).toHaveLength(1);
      const stored = rows[0]?.refresh_token_encrypted;
      expect(stored).toBeInstanceOf(Buffer);
      expect(stored?.toString("latin1")).not.toContain(refreshToken);

      expect(res.headers.location).not.toContain(refreshToken);
      expect(res.body).not.toContain(refreshToken);
      const status = await me(sessionOf(res));
      expect(status.body).not.toContain(refreshToken);
      expect(status.body).not.toContain(sessionId);

      const logged = logs.join("\n");
      expect(logged).not.toContain(refreshToken);
      expect(logged).not.toContain(sessionId);
    });

    it("never logs the authorization code or state", async () => {
      const { state, jar } = await startSignIn(app);
      const code = fake.issueCode(state);
      await callback(app, { code, state }, jar);
      const logged = logs.join("\n");
      expect(logged).toContain("/api/auth/callback");
      expect(logged).not.toContain(code);
      expect(logged).not.toContain(state);
    });

    it("lets several devices sign in at once", async () => {
      const laptop = sessionOf(await entraSignIn(app, fake));
      const desktop = sessionOf(await entraSignIn(app, fake));
      expect((await me(laptop)).statusCode).toBe(200);
      expect((await me(desktop)).statusCode).toBe(200);
    });
  });

  describe("no access", () => {
    it.each([
      ["in no CRM group", [OTHER_GROUP]],
      ["only in the admin group", [ADMIN_GROUP]],
      ["in no group at all", []],
    ])(
      "sends someone %s to the no-access page without a session or a User record",
      async (_, groupIds) => {
        const res = await entraSignIn(app, fake, { ...GRACE, groupIds });
        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe("/no-access");
        expect(res.cookies.find((c) => c.name === SESSION_COOKIE)).toBeUndefined();
        expect(await userCount()).toBe(0);
      },
    );

    it("Deactivates a User who has lost access and ends their sessions", async () => {
      const earlier = sessionOf(await entraSignIn(app, fake));
      expect((await me(earlier)).statusCode).toBe(200);

      const res = await entraSignIn(app, fake, { ...GRACE, groupIds: [] });
      expect(res.headers.location).toBe("/no-access");
      expect((await me(earlier)).statusCode).toBe(401);

      const row = await db
        .selectFrom("users")
        .select("deactivated_at")
        .where("entra_object_id", "=", GRACE.entraObjectId)
        .executeTakeFirstOrThrow();
      expect(row.deactivated_at).not.toBeNull();
    });

    it("makes a Deactivated User active again when they have access again", async () => {
      const first = await me(sessionOf(await entraSignIn(app, fake)));
      await entraSignIn(app, fake, { ...GRACE, groupIds: [] });
      const again = await me(sessionOf(await entraSignIn(app, fake)));
      expect(again.statusCode).toBe(200);
      expect(again.json<SessionStatus>().user.id).toBe(first.json<SessionStatus>().user.id);
    });
  });

  describe("failed sign-in", () => {
    async function expectFailed(res: LightMyRequestResponse, returnTo = "/"): Promise<void> {
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe(
        `/sign-in-failed?${new URLSearchParams({ returnTo }).toString()}`,
      );
      expect(res.cookies.find((c) => c.name === SESSION_COOKIE)).toBeUndefined();
      expect(await userCount()).toBe(0);
    }

    it("when the User cancels at Entra, keeping the page to retry", async () => {
      const { state, jar } = await startSignIn(app, "/companies");
      const res = await callback(
        app,
        { error: "access_denied", error_description: "The user cancelled", state },
        jar,
      );
      await expectFailed(res, "/companies");
      expect(fake.completedSignIns).toBe(0);
    });

    it("when the state doesn't match this browser's sign-in", async () => {
      const { state, jar } = await startSignIn(app);
      const code = fake.issueCode(state);
      await expectFailed(await callback(app, { code, state: "forged" }, jar));
      expect(fake.completedSignIns).toBe(0);
    });

    it("when the callback arrives in a browser that didn't start the sign-in", async () => {
      const { state } = await startSignIn(app);
      const code = fake.issueCode(state);
      await expectFailed(await callback(app, { code, state }, {}));
      expect(fake.completedSignIns).toBe(0);
    });

    it("when the sign-in cookie was tampered with", async () => {
      const { state, jar } = await startSignIn(app);
      const code = fake.issueCode(state);
      const sealed = jar[SIGN_IN_COOKIE] ?? "";
      const tampered = `${sealed.slice(0, -2)}${sealed.endsWith("AA") ? "BB" : "AA"}`;
      await expectFailed(await callback(app, { code, state }, { [SIGN_IN_COOKIE]: tampered }));
      expect(fake.completedSignIns).toBe(0);
    });

    it("when the sign-in took longer than 10 minutes", async () => {
      const { state, jar } = await startSignIn(app);
      const code = fake.issueCode(state);
      now = new Date(now.getTime() + 11 * 60_000);
      await expectFailed(await callback(app, { code, state }, jar));
    });

    it("when the callback is replayed after a successful sign-in", async () => {
      const { state, jar } = await startSignIn(app);
      const code = fake.issueCode(state);
      const first = await callback(app, { code, state }, jar);
      expect(first.headers.location).toBe("/");
      await sql`truncate sessions, users`.execute(db);
      // The browser no longer holds the sign-in cookie, and Entra won't redeem the code twice.
      await expectFailed(await callback(app, { code, state }, jarOf(first)));
    });

    it("when Entra rejects the code", async () => {
      fake.failWith = new EntraRejected("invalid_grant");
      const { state, jar } = await startSignIn(app);
      await expectFailed(await callback(app, { code: fake.issueCode(state), state }, jar));
    });

    it("when Entra can't be reached", async () => {
      fake.failWith = new EntraUnavailable("timeout");
      const { state, jar } = await startSignIn(app);
      await expectFailed(await callback(app, { code: fake.issueCode(state), state }, jar));
    });

    it("when the code is missing", async () => {
      const { state, jar } = await startSignIn(app);
      await expectFailed(await callback(app, { state }, jar));
    });
  });
});

describe.runIf(url)("sign-in configuration", () => {
  let app: FastifyInstance;
  let cleanup: () => Promise<void>;

  afterEach(async () => {
    await app.close();
    await cleanup();
  });

  it("goes to Entra in production", async () => {
    const schema = await createMigratedSchema(url ?? "");
    cleanup = schema.cleanup;
    const fake = new FakeEntra();
    app = await buildApp({
      env: { LOG_LEVEL: "silent", NODE_ENV: "production", DEV_SIGN_IN: false },
      db: schema.db,
      entra: entraSignInFor(fake),
    });

    const { res } = await startSignIn(app);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location?.startsWith(FAKE_AUTHORIZE_URL)).toBe(true);
    expect(res.cookies.find((c) => c.name === SIGN_IN_COOKIE)?.secure).toBe(true);

    const signedIn = await entraSignIn(app, fake);
    expect(signedIn.cookies.find((c) => c.name === SESSION_COOKIE)?.secure).toBe(true);
  });

  it("has no callback without Entra", async () => {
    const schema = await createMigratedSchema(url ?? "");
    cleanup = schema.cleanup;
    app = await buildApp({
      env: { LOG_LEVEL: "silent", NODE_ENV: "development", DEV_SIGN_IN: true },
      db: schema.db,
    });
    const res = await app.inject({ method: "GET", url: "/api/auth/callback?code=x&state=y" });
    expect(res.statusCode).toBe(404);
  });
});
