import { createHash, randomBytes } from "node:crypto";
import {
  IDLE_LIMIT_SECONDS,
  type DevSignInData,
  type Role,
  type SessionStatus,
  type User,
} from "@customcrm/shared";
import type { Db } from "../db/database.ts";
import {
  EntraRejected,
  EntraUnavailable,
  type EntraIdentity,
  type EntraSignIn,
  type RecheckResult,
} from "./entra.ts";
import { createRefreshTokenBox, type SecretBox } from "./secret-box.ts";

/**
 * The Session lifecycle (see GLOSSARY.md and ADR 0002): starting a Session, resuming it on each
 * request, and ending it. Behind this interface sit the access rule, recording and Deactivating
 * Users, the idle limit, the 10-minute recheck with Entra and the sealing of refresh tokens.
 */
export interface Sessions {
  /**
   * Starts a Session for someone Entra has just signed in. Someone not in the CRM group gets no
   * Session; if they were a User, they are Deactivated and all their Sessions end.
   */
  startFromEntra(signIn: { identity: EntraIdentity; refreshToken: string }): Promise<StartOutcome>;
  /** Development and tests only: a Session as a chosen fake User and Role, never rechecked. */
  startDevelopment(identity: DevSignInData): Promise<StartedSession>;
  /**
   * The User behind a Session, as they are now. With `activity`, the request moves the idle
   * limit forward. A Session past the idle limit, or that Entra no longer vouches for, has
   * ended. While Entra can't be reached for a due recheck, the Session is kept and the recheck
   * stays due.
   */
  resume(
    sessionId: string,
    options: { activity: boolean; log?: SessionLog },
  ): Promise<ResumeOutcome>;
  /** Ends one Session. The User's other Sessions are untouched. */
  end(sessionId: string): Promise<void>;
}

/** A new Session: its opaque ID, which only the User's browser ever holds, and its status. */
export type StartedSession = SessionStatus & { sessionId: string };

export type StartOutcome = ({ status: "started" } & StartedSession) | { status: "no-access" };

export type ResumeOutcome =
  ({ status: "active" } & SessionStatus) | { status: "ended" } | { status: "entra-unavailable" };

/** Where the reasons a Session ends are logged. */
export interface SessionLog {
  warn(details: object, message: string): void;
  error(details: object, message: string): void;
}

export interface SessionsDeps {
  db: Db;
  clock: () => Date;
  /** Sign-in through Entra. Without it, Sessions come only from the development sign-in. */
  entra?: EntraSignIn | undefined;
}

/** How long a Session goes before the server asks Entra again whether its User has access. */
const RECHECK_INTERVAL_MS = 10 * 60_000;
const IDLE_LIMIT_MS = IDLE_LIMIT_SECONDS * 1000;

/** 32 random bytes, base64url-encoded without padding. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const SILENT: SessionLog = { warn: () => undefined, error: () => undefined };

/**
 * The access rule (ADR 0002): only CRM-group members get in; they are Admins if also in the
 * admin group. Being only in the admin group gives no access.
 */
function roleFromGroups(
  groupIds: readonly string[],
  groups: Pick<EntraSignIn, "crmGroupId" | "adminGroupId">,
): Role | undefined {
  if (!groupIds.includes(groups.crmGroupId)) return undefined;
  return groupIds.includes(groups.adminGroupId) ? "admin" : "member";
}

/** Only this hash is stored, so the sessions table alone cannot be turned back into cookies. */
function hashSessionId(sessionId: string): Buffer {
  return createHash("sha256").update(sessionId).digest();
}

function idleSecondsLeft(lastActivityAt: Date, now: Date): number {
  const expiresAt = lastActivityAt.getTime() + IDLE_LIMIT_MS;
  return Math.max(0, Math.floor((expiresAt - now.getTime()) / 1000));
}

interface UserRow {
  id: string;
  display_name: string;
  email: string;
  role: Role;
}

function toUser(row: UserRow): User {
  return { id: row.id, displayName: row.display_name, email: row.email, role: row.role };
}

/** A Session found by its ID, as far as the recheck needs it. */
interface SessionRow {
  idHash: Buffer;
  user: User;
  entraObjectId: string;
  lastRecheckAt: Date;
  /** Null for development Sessions, which Entra knows nothing about. */
  refreshTokenEncrypted: Buffer | null;
}

type Recheck = (session: SessionRow, now: Date, log: SessionLog) => Promise<ResumeOutcome | User>;

export function createSessions({ db, clock, entra }: SessionsDeps): Sessions {
  const refreshTokenBox =
    entra === undefined ? undefined : createRefreshTokenBox(entra.sessionSecret);
  const recheck =
    entra === undefined || refreshTokenBox === undefined
      ? undefined
      : createRecheck(db, entra, refreshTokenBox);

  /**
   * Creates the User, or updates the same record matched by their Entra object ID (never by
   * email, which can change). Signing in again makes a Deactivated User active.
   */
  async function recordSignIn(identity: DevSignInData): Promise<User> {
    const row = await db
      .insertInto("users")
      .values({
        entra_object_id: identity.entraObjectId,
        display_name: identity.displayName,
        email: identity.email,
        role: identity.role,
      })
      .onConflict((oc) =>
        oc.column("entra_object_id").doUpdateSet({
          display_name: identity.displayName,
          email: identity.email,
          role: identity.role,
          deactivated_at: null,
          updated_at: new Date(),
        }),
      )
      .returning(["id", "display_name", "email", "role"])
      .executeTakeFirstOrThrow();
    return toUser(row);
  }

  async function startSession(
    user: User,
    refreshTokenEncrypted: Buffer | null,
  ): Promise<StartedSession> {
    const sessionId = randomBytes(32).toString("base64url");
    const now = clock();
    await db
      .insertInto("sessions")
      .values({
        id_hash: hashSessionId(sessionId),
        user_id: user.id,
        refresh_token_encrypted: refreshTokenEncrypted,
        created_at: now,
        last_activity_at: now,
        last_recheck_at: now,
      })
      .execute();
    return { sessionId, user, idleExpiresInSeconds: IDLE_LIMIT_SECONDS };
  }

  return {
    async startFromEntra({ identity, refreshToken }) {
      if (entra === undefined || refreshTokenBox === undefined) {
        throw new Error("Sign-in through Entra is not configured");
      }
      const role = roleFromGroups(identity.groupIds, entra);
      if (role === undefined) {
        await deactivateUser(db, identity.entraObjectId);
        return { status: "no-access" };
      }
      const user = await recordSignIn({
        entraObjectId: identity.entraObjectId,
        displayName: identity.displayName,
        email: identity.email,
        role,
      });
      return {
        status: "started",
        ...(await startSession(user, refreshTokenBox.seal(refreshToken))),
      };
    },

    async startDevelopment(identity) {
      return startSession(await recordSignIn(identity), null);
    },

    async resume(sessionId, { activity, log = SILENT }) {
      if (!SESSION_ID_PATTERN.test(sessionId)) return { status: "ended" };
      const idHash = hashSessionId(sessionId);
      const now = clock();
      const row = await db
        .selectFrom("sessions")
        .innerJoin("users", "users.id", "sessions.user_id")
        .select([
          "users.id",
          "users.entra_object_id",
          "users.display_name",
          "users.email",
          "users.role",
          "sessions.last_activity_at",
          "sessions.last_recheck_at",
          "sessions.refresh_token_encrypted",
        ])
        .where("sessions.id_hash", "=", idHash)
        .where("users.deactivated_at", "is", null)
        .executeTakeFirst();
      if (row === undefined) return { status: "ended" };

      if (now.getTime() - row.last_activity_at.getTime() > IDLE_LIMIT_MS) {
        await db.deleteFrom("sessions").where("id_hash", "=", idHash).execute();
        return { status: "ended" };
      }

      let lastActivityAt = row.last_activity_at;
      if (activity && now > lastActivityAt) {
        // Only ever forward, so a slower concurrent request can't shorten the Session.
        await db
          .updateTable("sessions")
          .set({ last_activity_at: now })
          .where("id_hash", "=", idHash)
          .where("last_activity_at", "<", now)
          .execute();
        lastActivityAt = now;
      }

      let user = toUser(row);
      if (recheck !== undefined) {
        const rechecked = await recheck(
          {
            idHash,
            user,
            entraObjectId: row.entra_object_id,
            lastRecheckAt: row.last_recheck_at,
            refreshTokenEncrypted: row.refresh_token_encrypted,
          },
          now,
          log,
        );
        if ("status" in rechecked) return rechecked;
        user = rechecked;
      }
      return { status: "active", user, idleExpiresInSeconds: idleSecondsLeft(lastActivityAt, now) };
    },

    async end(sessionId) {
      if (!SESSION_ID_PATTERN.test(sessionId)) return;
      await db.deleteFrom("sessions").where("id_hash", "=", hashSessionId(sessionId)).execute();
    },
  };
}

/**
 * A User who no longer has access is Deactivated and all their Sessions end. Someone who was
 * never a User is not recorded.
 */
async function deactivateUser(db: Db, entraObjectId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const user = await trx
      .updateTable("users")
      .set((eb) => ({
        deactivated_at: eb.fn.coalesce("deactivated_at", eb.val(new Date())),
        updated_at: new Date(),
      }))
      .where("entra_object_id", "=", entraObjectId)
      .returning("id")
      .executeTakeFirst();
    if (user !== undefined) {
      await trx.deleteFrom("sessions").where("user_id", "=", user.id).execute();
    }
  });
}

/**
 * Brings a Session up to date with Entra if its last check is more than the recheck interval
 * old. Answers the User as they are now, or how the Session ends up if it isn't active.
 */
function createRecheck(db: Db, entra: EntraSignIn, refreshTokenBox: SecretBox): Recheck {
  /** Ends a Session that can't be checked any more. The User's other Sessions don't end. */
  async function endUncheckable(
    session: SessionRow,
    log: SessionLog,
    reason: string,
  ): Promise<ResumeOutcome> {
    log.warn({ reason }, "The session could not be rechecked and ends");
    await db.deleteFrom("sessions").where("id_hash", "=", session.idHash).execute();
    return { status: "ended" };
  }

  /**
   * Claims a Session's due recheck at `now`, so that of several concurrent requests only one
   * asks Entra with the Session's refresh token. True for the request that got the claim.
   */
  async function claim(session: SessionRow, now: Date): Promise<boolean> {
    const result = await db
      .updateTable("sessions")
      .set({ last_recheck_at: now })
      .where("id_hash", "=", session.idHash)
      .where("last_recheck_at", "=", session.lastRecheckAt)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /** Gives back a claim whose recheck failed, so the next request tries again. */
  async function release(session: SessionRow, claimedAt: Date): Promise<void> {
    await db
      .updateTable("sessions")
      .set({ last_recheck_at: session.lastRecheckAt })
      .where("id_hash", "=", session.idHash)
      .where("last_recheck_at", "=", claimedAt)
      .execute();
  }

  /**
   * Keeps what a successful recheck found: the new refresh token, sealed, and the User's
   * current name, email and Role. Ended if the Session has ended or the User has been
   * Deactivated in the meantime, which this never undoes.
   */
  async function apply(
    session: SessionRow,
    identity: EntraIdentity,
    role: Role,
    refreshToken: string,
  ): Promise<ResumeOutcome | User> {
    const user = await db.transaction().execute(async (trx) => {
      const kept = await trx
        .updateTable("sessions")
        .set({ refresh_token_encrypted: refreshTokenBox.seal(refreshToken) })
        .where("id_hash", "=", session.idHash)
        .returning("user_id")
        .executeTakeFirst();
      if (kept === undefined) return undefined;
      return trx
        .updateTable("users")
        .set({
          display_name: identity.displayName,
          email: identity.email,
          role,
          updated_at: new Date(),
        })
        .where("id", "=", kept.user_id)
        .where("deactivated_at", "is", null)
        .returning(["id", "display_name", "email", "role"])
        .executeTakeFirst();
    });
    return user === undefined ? { status: "ended" } : toUser(user);
  }

  return async (session, now, log) => {
    if (session.refreshTokenEncrypted === null) return session.user;
    if (now.getTime() - session.lastRecheckAt.getTime() <= RECHECK_INTERVAL_MS) return session.user;
    // Another request is already rechecking this Session.
    if (!(await claim(session, now))) return session.user;

    const refreshToken = refreshTokenBox.open(session.refreshTokenEncrypted);
    if (refreshToken === undefined) {
      return endUncheckable(
        session,
        log,
        "The refresh token was sealed with another session secret",
      );
    }

    let result: RecheckResult;
    try {
      result = await entra.connection.recheck(refreshToken);
    } catch (error) {
      if (error instanceof EntraRejected) {
        return endUncheckable(session, log, `${error.name}: ${error.message}`);
      }
      await release(session, now);
      if (!(error instanceof EntraUnavailable)) throw error;
      // The Session is kept, so an Entra outage doesn't sign everyone out.
      log.error({ reason: `${error.name}: ${error.message}` }, "Entra unavailable for the recheck");
      return { status: "entra-unavailable" };
    }

    if (result.access === "sign-in-again") {
      return endUncheckable(session, log, "Entra asks the User to sign in again");
    }
    if (result.access === "granted" && result.identity.entraObjectId !== session.entraObjectId) {
      return endUncheckable(session, log, "Entra reported another User for this session");
    }
    const role =
      result.access === "granted" ? roleFromGroups(result.identity.groupIds, entra) : undefined;
    if (result.access === "lost" || role === undefined) {
      // Disabled, deleted, unassigned from the app, or removed from the CRM group: every
      // Session of the User ends.
      await deactivateUser(db, session.entraObjectId);
      return { status: "ended" };
    }
    return apply(session, result.identity, role, result.refreshToken);
  };
}
