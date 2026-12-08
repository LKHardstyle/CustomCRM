import type { SessionStatus } from "@customcrm/shared";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EntraIdentity } from "../src/auth/entra.ts";
import { EntraRejected, EntraUnavailable } from "../src/auth/entra.ts";
import { createSessions, type ResumeOutcome, type Sessions } from "../src/auth/sessions.ts";
import type { Db } from "../src/db/database.ts";
import { createMigratedSchema, testDatabaseUrl } from "./db.ts";
import {
  ADMIN_GROUP,
  completedSignIn,
  CRM_GROUP,
  entraSignInFor,
  FakeEntra,
  GRACE,
  OTHER_GROUP,
} from "./fake-entra.ts";
import { ADA } from "./sign-in.ts";

const url = testDatabaseUrl();
const MINUTE = 60_000;
const SIGNED_IN_AT = new Date("2026-12-07T09:00:00Z");

describe.runIf(url)("Sessions", () => {
  let db: Db;
  let cleanup: () => Promise<void>;
  let fake: FakeEntra;
  let now: Date;
  let sessions: Sessions;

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
    sessions = createSessions({ db, clock: () => now, entra: entraSignInFor(fake) });
  });

  const at = (minutes: number, seconds = 0): void => {
    now = new Date(SIGNED_IN_AT.getTime() + minutes * MINUTE + seconds * 1000);
  };

  /** Signs in through (fake) Entra and returns the new Session's ID. */
  async function signIn(identity: EntraIdentity = GRACE): Promise<string> {
    const started = await sessions.startFromEntra(await completedSignIn(fake, identity));
    if (started.status !== "started") throw new Error("Sign-in was refused");
    return started.sessionId;
  }
  const resume = (sessionId: string, activity = true): Promise<ResumeOutcome> =>
    sessions.resume(sessionId, { activity });

  async function activeStatus(sessionId: string, activity = true): Promise<SessionStatus> {
    const outcome = await resume(sessionId, activity);
    if (outcome.status !== "active") throw new Error(`The Session is ${outcome.status}`);
    return { user: outcome.user, idleExpiresInSeconds: outcome.idleExpiresInSeconds };
  }

  async function deactivatedAt(entraObjectId: string): Promise<Date | null> {
    const row = await db
      .selectFrom("users")
      .select("deactivated_at")
      .where("entra_object_id", "=", entraObjectId)
      .executeTakeFirstOrThrow();
    return row.deactivated_at;
  }

  describe("starting from Entra", () => {
    it("makes a CRM-group member a Member, and a User also in the admin group an Admin", async () => {
      const member = await activeStatus(await signIn());
      expect(member.user).toMatchObject({ displayName: GRACE.displayName, role: "member" });
      expect(member.idleExpiresInSeconds).toBe(3600);

      const admin = await activeStatus(
        await signIn({ ...GRACE, groupIds: [CRM_GROUP, ADMIN_GROUP] }),
      );
      expect(admin.user).toMatchObject({ id: member.user.id, role: "admin" });
    });

    it.each([
      ["in no CRM group", [OTHER_GROUP]],
      ["only in the admin group", [ADMIN_GROUP]],
      ["in no group at all", []],
    ])("refuses someone %s without recording a User", async (_, groupIds) => {
      const outcome = await sessions.startFromEntra(
        await completedSignIn(fake, { ...GRACE, groupIds }),
      );
      expect(outcome).toEqual({ status: "no-access" });
      const users = await db.selectFrom("users").select("id").execute();
      expect(users).toHaveLength(0);
    });

    it("keeps the same User when their email changes, and refreshes name and email", async () => {
      const before = await activeStatus(await signIn());
      const after = await activeStatus(
        await signIn({ ...GRACE, displayName: "Grace B. Hopper", email: "grace.b@example.com" }),
      );
      expect(after.user).toEqual({
        ...before.user,
        displayName: "Grace B. Hopper",
        email: "grace.b@example.com",
      });
    });

    it("Deactivates a User who has lost access and ends their Sessions", async () => {
      const earlier = await signIn();
      expect(
        await sessions.startFromEntra(await completedSignIn(fake, { ...GRACE, groupIds: [] })),
      ).toEqual({ status: "no-access" });
      expect(await resume(earlier)).toEqual({ status: "ended" });
      expect(await deactivatedAt(GRACE.entraObjectId)).not.toBeNull();
    });

    it("makes a Deactivated User active again, on the same record, when they have access again", async () => {
      const first = await activeStatus(await signIn());
      await sessions.startFromEntra(await completedSignIn(fake, { ...GRACE, groupIds: [] }));
      const again = await activeStatus(await signIn());
      expect(again.user.id).toBe(first.user.id);
      expect(await deactivatedAt(GRACE.entraObjectId)).toBeNull();
    });

    it("stores the refresh token encrypted", async () => {
      await signIn();
      const refreshToken = fake.refreshTokens.at(-1) ?? "";
      const rows = await db.selectFrom("sessions").select("refresh_token_encrypted").execute();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.refresh_token_encrypted).toBeInstanceOf(Buffer);
      expect(rows[0]?.refresh_token_encrypted?.toString("latin1")).not.toContain(refreshToken);
    });
  });

  describe("the idle limit", () => {
    it("ends a Session idle for more than 60 minutes", async () => {
      const session = await signIn();
      at(60);
      expect((await resume(session)).status).toBe("active");
      at(120, 1);
      expect(await resume(session)).toEqual({ status: "ended" });
      // Ended, not merely refused: going back in time does not bring it back.
      at(61);
      expect(await resume(session)).toEqual({ status: "ended" });
    });

    it("keeps a Session with regular activity valid well past 8 hours", async () => {
      const session = await sessions.startDevelopment(ADA);
      for (let minutes = 59; minutes <= 10 * 59; minutes += 59) {
        at(minutes);
        expect((await resume(session.sessionId)).status).toBe("active");
      }
    });

    it("reports the time left until the idle limit", async () => {
      const session = await signIn();
      at(20);
      await resume(session);
      at(45, 30);
      expect((await activeStatus(session, false)).idleExpiresInSeconds).toBe(34 * 60 + 30);
    });

    it("doesn't move the limit for a resume without activity", async () => {
      const session = await signIn();
      at(59);
      expect((await activeStatus(session, false)).idleExpiresInSeconds).toBe(60);
      at(60, 1);
      expect(await resume(session, false)).toEqual({ status: "ended" });
    });

    it("never moves the limit backwards for a slower request", async () => {
      const session = await signIn();
      at(30);
      await resume(session);
      at(10);
      await resume(session);
      at(89);
      expect((await resume(session)).status).toBe("active");
    });
  });

  describe("the 10-minute recheck with Entra", () => {
    it("rechecks once the last check is more than 10 minutes old, counted from that check", async () => {
      const session = await signIn();

      at(10);
      expect((await resume(session)).status).toBe("active");
      expect(fake.rechecked).toHaveLength(0);

      at(10, 1);
      expect((await resume(session)).status).toBe("active");
      expect(fake.rechecked).toHaveLength(1);

      at(20);
      await resume(session);
      expect(fake.rechecked).toHaveLength(1);

      at(20, 2);
      await resume(session);
      expect(fake.rechecked).toHaveLength(2);
    });

    it("rechecks even a resume without activity", async () => {
      const session = await signIn();
      at(10, 1);
      await resume(session, false);
      expect(fake.rechecked).toHaveLength(1);
    });

    it("keeps the rotated refresh token from each recheck, encrypted, for the next one", async () => {
      const session = await signIn();
      const fromSignIn = fake.refreshTokens.at(-1);

      at(10, 1);
      await resume(session);
      const rotated = fake.refreshTokens.at(-1) ?? "";
      expect(rotated).not.toBe(fromSignIn);
      const rows = await db.selectFrom("sessions").select("refresh_token_encrypted").execute();
      expect(rows[0]?.refresh_token_encrypted?.toString("latin1")).not.toContain(rotated);

      at(20, 2);
      expect((await resume(session)).status).toBe("active");
      expect(fake.rechecked).toEqual([fromSignIn, rotated]);
    });

    it.each<[string, string[], "admin" | "member"]>([
      ["added to", [CRM_GROUP], "admin"],
      ["removed from", [CRM_GROUP, ADMIN_GROUP], "member"],
    ])(
      "applies a changed Role at once when the User is %s the admin group",
      async (_, signedInGroups, role) => {
        const session = await signIn({ ...GRACE, groupIds: signedInGroups });
        const before = await activeStatus(session);
        fake.next = {
          ...GRACE,
          groupIds: role === "admin" ? [CRM_GROUP, ADMIN_GROUP] : [CRM_GROUP],
        };

        at(10);
        expect((await activeStatus(session)).user.role).toBe(before.user.role);
        at(10, 1);
        expect((await activeStatus(session)).user.role).toBe(role);
      },
    );

    it("keeps the Session while Entra can't be reached, and retries", async () => {
      const session = await signIn();
      const fromSignIn = fake.refreshTokens.at(-1);

      at(10, 1);
      fake.recheckAnswer = new EntraUnavailable("connect ECONNREFUSED login.example");
      expect(await resume(session)).toEqual({ status: "entra-unavailable" });

      at(10, 2);
      fake.recheckAnswer = "granted";
      expect((await resume(session)).status).toBe("active");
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
    ])("ends only that Session when %s", async (_, answerWrongly) => {
      const laptop = await signIn();
      at(5);
      const desktop = await signIn();

      at(10, 1);
      answerWrongly(fake);
      expect(await resume(laptop)).toEqual({ status: "ended" });
      at(10, 2);
      expect(await resume(laptop)).toEqual({ status: "ended" });
      expect(fake.rechecked).toHaveLength(1);

      // The User keeps their other Session, unchanged.
      expect((await activeStatus(desktop)).user.displayName).toBe(GRACE.displayName);
      expect(await deactivatedAt(GRACE.entraObjectId)).toBeNull();
    });

    it("ends a Session whose refresh token can no longer be read", async () => {
      const session = await signIn();
      // As after a change of the session secret.
      const restarted = createSessions({
        db,
        clock: () => now,
        entra: {
          ...entraSignInFor(fake),
          sessionSecret: "another-session-secret-of-at-least-32-chars",
        },
      });
      at(10, 1);
      expect(await restarted.resume(session, { activity: true })).toEqual({ status: "ended" });
      expect(fake.rechecked).toHaveLength(0);
    });

    describe("a User who has lost access", () => {
      it.each<[string, (fake: FakeEntra) => void]>([
        [
          "disabled, deleted or unassigned from the app in Entra",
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
      ])("is Deactivated, with every Session ended, when %s", async (_, loseAccess) => {
        const laptop = await signIn();
        at(5);
        const desktop = await signIn();

        at(10, 1);
        loseAccess(fake);
        expect(await resume(laptop)).toEqual({ status: "ended" });
        // The desktop Session's own recheck isn't due yet; it has ended all the same.
        expect(await resume(desktop)).toEqual({ status: "ended" });
        expect(fake.rechecked).toHaveLength(1);
        expect(await deactivatedAt(GRACE.entraObjectId)).not.toBeNull();
      });

      it("becomes active again on the same record when signing in with access again", async () => {
        const session = await signIn();
        const before = await activeStatus(session);
        at(10, 1);
        fake.recheckAnswer = "lost";
        expect(await resume(session)).toEqual({ status: "ended" });

        fake.recheckAnswer = "granted";
        expect((await activeStatus(await signIn())).user.id).toBe(before.user.id);
      });
    });

    it("asks Entra once when several resumes find the same recheck due", async () => {
      const session = await signIn();
      at(10, 1);
      const outcomes = await Promise.all([1, 2, 3, 4].map(() => resume(session)));
      expect(outcomes.map((o) => o.status)).toEqual(["active", "active", "active", "active"]);
      expect(fake.rechecked).toHaveLength(1);
    });
  });

  describe("development Sessions", () => {
    it("start as the chosen User and Role, and are never rechecked", async () => {
      const started = await sessions.startDevelopment(ADA);
      expect(started.user).toMatchObject({ displayName: ADA.displayName, role: "member" });
      expect(started.idleExpiresInSeconds).toBe(3600);
      at(30);
      expect((await activeStatus(started.sessionId)).user.id).toBe(started.user.id);
      expect(fake.rechecked).toHaveLength(0);
    });
  });

  describe("ending", () => {
    it("ends only that Session", async () => {
      const laptop = await signIn();
      const desktop = await signIn();
      await sessions.end(laptop);
      expect(await resume(laptop)).toEqual({ status: "ended" });
      expect((await resume(desktop)).status).toBe("active");
    });

    it("treats an unknown or malformed Session ID as ended", async () => {
      expect(await resume("not-a-session")).toEqual({ status: "ended" });
      expect(await resume("A".repeat(43))).toEqual({ status: "ended" });
      await expect(sessions.end("not-a-session")).resolves.toBeUndefined();
    });
  });
});
