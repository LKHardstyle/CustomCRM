import type { Company, Problem, SessionStatus } from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EntraRejected, EntraUnavailable } from "../src/auth/entra.ts";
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
  OTHER_GROUP,
} from "./fake-entra.ts";

const url = testDatabaseUrl();
const MINUTE = 60_000;
const SIGNED_IN_AT = new Date("2026-12-07T09:00:00Z");

describe.runIf(url)("10-minute recheck with Entra", () => {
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
    await sql`truncate sessions, users, employees, companies`.execute(db);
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

  it("rechecks before answering once the last check is more than 10 minutes old", async () => {
    const cookies = sessionOf(await entraSignIn(app, fake));

    at(10);
    expect((await companies(cookies)).statusCode).toBe(200);
    expect(fake.rechecked).toHaveLength(0);

    at(10, 1);
    expect((await companies(cookies)).statusCode).toBe(200);
    expect(fake.rechecked).toHaveLength(1);

    // Counted from that recheck, not from sign-in.
    at(20);
    expect((await companies(cookies)).statusCode).toBe(200);
    expect(fake.rechecked).toHaveLength(1);

    at(20, 2);
    expect((await companies(cookies)).statusCode).toBe(200);
    expect(fake.rechecked).toHaveLength(2);
  });

  it("keeps the rotated refresh token from each recheck, encrypted, for the next one", async () => {
    const cookies = sessionOf(await entraSignIn(app, fake));
    const fromSignIn = fake.refreshTokens.at(-1);

    at(10, 1);
    await companies(cookies);
    const rotated = fake.refreshTokens.at(-1) ?? "";
    expect(rotated).not.toBe(fromSignIn);

    const rows = await db.selectFrom("sessions").select("refresh_token_encrypted").execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.refresh_token_encrypted).toBeInstanceOf(Buffer);
    expect(rows[0]?.refresh_token_encrypted?.toString("latin1")).not.toContain(rotated);

    at(20, 2);
    expect((await companies(cookies)).statusCode).toBe(200);
    expect(fake.rechecked).toEqual([fromSignIn, rotated]);
  });

  describe("a changed Role", () => {
    const archive = async (cookies: Record<string, string>, name: string) => {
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
    const roleOf = async (cookies: Record<string, string>) =>
      (await app.inject({ method: "GET", url: "/api/auth/me", cookies })).json<SessionStatus>().user
        .role;

    it("applies at once when the User is added to the admin group", async () => {
      const cookies = sessionOf(await entraSignIn(app, fake));
      fake.next = { ...GRACE, groupIds: [CRM_GROUP, ADMIN_GROUP] };

      at(10);
      expect((await archive(cookies, "Before GmbH")).statusCode).toBe(403);

      at(10, 1);
      expect((await archive(cookies, "After GmbH")).statusCode).toBe(204);
      expect(await roleOf(cookies)).toBe("admin");
    });

    it("applies at once when the User is removed from the admin group", async () => {
      const cookies = sessionOf(
        await entraSignIn(app, fake, { ...GRACE, groupIds: [CRM_GROUP, ADMIN_GROUP] }),
      );
      fake.next = { ...GRACE, groupIds: [CRM_GROUP] };

      at(10);
      expect((await archive(cookies, "Before GmbH")).statusCode).toBe(204);

      at(10, 1);
      expect((await archive(cookies, "After GmbH")).statusCode).toBe(403);
      expect(await roleOf(cookies)).toBe("member");
    });
  });

  it("answers 503 while Entra can't be reached, keeps the session and retries", async () => {
    const cookies = sessionOf(await entraSignIn(app, fake));
    const fromSignIn = fake.refreshTokens.at(-1);

    at(10, 1);
    fake.recheckAnswer = new EntraUnavailable("connect ECONNREFUSED login.example");
    const res = await companies(cookies);
    expect(res.statusCode).toBe(503);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.json<Problem>()).toMatchObject({ status: 503, title: "Service Unavailable" });
    expect(res.body).not.toContain("ECONNREFUSED");

    at(10, 2);
    fake.recheckAnswer = "granted";
    expect((await companies(cookies)).statusCode).toBe(200);
    expect(fake.rechecked).toEqual([fromSignIn, fromSignIn]);
  });

  it.each<[string, (fake: FakeEntra) => void]>([
    [
      "Entra asks the User to sign in again (password change, sign-in policy)",
      (f) => {
        f.recheckAnswer = "sign-in-again";
      },
    ],
    [
      "Entra's answer fails its checks",
      (f) => {
        f.recheckAnswer = new EntraRejected("The ID token's signature is invalid");
      },
    ],
    [
      "Entra reports someone else",
      (f) => {
        f.next = { ...GRACE, entraObjectId: "someone-else", displayName: "Someone Else" };
      },
    ],
  ])("ends only that session when %s", async (_, answerWrongly) => {
    const laptop = sessionOf(await entraSignIn(app, fake));
    at(5);
    const desktop = sessionOf(await entraSignIn(app, fake));

    at(10, 1);
    answerWrongly(fake);
    expect((await companies(laptop)).statusCode).toBe(401);
    at(10, 2);
    expect((await companies(laptop)).statusCode).toBe(401);
    expect(fake.rechecked).toHaveLength(1);

    // The User keeps their other session, unchanged.
    const status = await app.inject({ method: "GET", url: "/api/auth/me", cookies: desktop });
    expect(status.statusCode).toBe(200);
    expect(status.json<SessionStatus>().user.displayName).toBe(GRACE.displayName);
  });

  it("ends a session whose refresh token can no longer be read", async () => {
    const cookies = sessionOf(await entraSignIn(app, fake));
    // As after a change of the session secret.
    const restarted = await buildApp({
      env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: false },
      db,
      entra: {
        ...entraSignInFor(fake),
        sessionSecret: "another-session-secret-of-at-least-32-chars",
      },
      clock: () => now,
    });
    try {
      const get = () => restarted.inject({ method: "GET", url: "/api/companies", cookies });
      at(10, 1);
      expect((await get()).statusCode).toBe(401);
      at(10, 2);
      expect((await get()).statusCode).toBe(401);
      expect(fake.rechecked).toHaveLength(0);
    } finally {
      await restarted.close();
    }
  });

  describe("a User who has lost access", () => {
    it.each<[string, (fake: FakeEntra) => void]>([
      [
        "disabled or deleted in Entra",
        (f) => {
          f.recheckAnswer = "lost";
        },
      ],
      [
        "removed from the CRM group",
        (f) => {
          f.next = { ...GRACE, groupIds: [ADMIN_GROUP, OTHER_GROUP] };
        },
      ],
    ])("is Deactivated, with every session ended, when %s", async (_, loseAccess) => {
      const laptop = sessionOf(await entraSignIn(app, fake));
      at(5);
      const desktop = sessionOf(await entraSignIn(app, fake));

      at(10, 1);
      loseAccess(fake);
      const res = await companies(laptop);
      expect(res.statusCode).toBe(401);
      expect(res.headers["content-type"]).toContain("application/problem+json");
      expect(res.json<Problem>()).toMatchObject({ status: 401, title: "Unauthorized" });
      // The desktop session's own recheck isn't due yet; it has ended all the same.
      expect((await companies(desktop)).statusCode).toBe(401);
      expect(fake.rechecked).toHaveLength(1);

      const row = await db
        .selectFrom("users")
        .select("deactivated_at")
        .where("entra_object_id", "=", GRACE.entraObjectId)
        .executeTakeFirstOrThrow();
      expect(row.deactivated_at).not.toBeNull();
    });

    it("becomes active again on the same record when signing in with access again", async () => {
      const cookies = sessionOf(await entraSignIn(app, fake));
      const before = await app.inject({ method: "GET", url: "/api/auth/me", cookies });

      at(10, 1);
      fake.recheckAnswer = "lost";
      expect((await companies(cookies)).statusCode).toBe(401);

      fake.recheckAnswer = "granted";
      const again = sessionOf(await entraSignIn(app, fake));
      const after = await app.inject({ method: "GET", url: "/api/auth/me", cookies: again });
      expect(after.statusCode).toBe(200);
      expect(after.json<SessionStatus>().user.id).toBe(before.json<SessionStatus>().user.id);
    });
  });

  it("asks Entra once when several requests find the same recheck due", async () => {
    const cookies = sessionOf(await entraSignIn(app, fake));
    at(10, 1);
    const answers = await Promise.all([
      companies(cookies),
      companies(cookies),
      companies(cookies),
      companies(cookies),
    ]);
    expect(answers.map((res) => res.statusCode)).toEqual([200, 200, 200, 200]);
    expect(fake.rechecked).toHaveLength(1);
  });
});
