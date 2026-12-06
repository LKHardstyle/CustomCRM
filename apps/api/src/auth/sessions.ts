import { createHash, randomBytes } from "node:crypto";
import { IDLE_LIMIT_SECONDS, type DevSignInData, type User } from "@customcrm/shared";
import type { Db } from "../db/database.ts";

/** 32 random bytes, base64url-encoded without padding. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Only this hash is stored, so the sessions table alone cannot be turned back into cookies. */
function hashSessionId(sessionId: string): Buffer {
  return createHash("sha256").update(sessionId).digest();
}

interface UserRow {
  id: string;
  display_name: string;
  email: string;
  role: User["role"];
}

function toUser(row: UserRow): User {
  return { id: row.id, displayName: row.display_name, email: row.email, role: row.role };
}

/** Who a User is, as reported at sign-in. The Entra sign-in will report the same shape. */
export type Identity = DevSignInData;

/**
 * Records the User at sign-in: creates them, or updates the same record matched by their Entra
 * object ID (never by email, which can change). Signing in again makes a Deactivated User active.
 */
export async function recordSignIn(db: Db, identity: Identity): Promise<User> {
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

/**
 * Starts a session at `now` and returns its opaque ID, which only the User's browser ever holds.
 * Sessions from Entra keep the (already encrypted) refresh token for the recheck.
 */
export async function startSession(
  db: Db,
  userId: string,
  now: Date,
  refreshTokenEncrypted: Buffer | null = null,
): Promise<string> {
  const sessionId = randomBytes(32).toString("base64url");
  await db
    .insertInto("sessions")
    .values({
      id_hash: hashSessionId(sessionId),
      user_id: userId,
      refresh_token_encrypted: refreshTokenEncrypted,
      created_at: now,
      last_activity_at: now,
      last_recheck_at: now,
    })
    .execute();
  return sessionId;
}

/**
 * A User who no longer has access is Deactivated and all their sessions end. Someone who was
 * never a User is not recorded.
 */
export async function deactivateUser(db: Db, entraObjectId: string): Promise<void> {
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

const IDLE_LIMIT_MS = IDLE_LIMIT_SECONDS * 1000;

/** A session that is still valid: whose it is, and when it ends unless there is activity. */
export interface ActiveSession {
  user: User;
  idleExpiresAt: Date;
}

/** Whole seconds left until an active session reaches the idle limit. */
export function idleSecondsLeft(idleExpiresAt: Date, now: Date): number {
  return Math.max(0, Math.floor((idleExpiresAt.getTime() - now.getTime()) / 1000));
}

/**
 * The active User behind a session ID, or undefined if there is no such session. A session idle
 * for more than the idle limit is ended here. With `activity`, the request counts as activity
 * and moves the idle limit forward.
 */
export async function resumeSession(
  db: Db,
  sessionId: string,
  now: Date,
  { activity }: { activity: boolean },
): Promise<ActiveSession | undefined> {
  if (!SESSION_ID_PATTERN.test(sessionId)) return undefined;
  const idHash = hashSessionId(sessionId);
  const row = await db
    .selectFrom("sessions")
    .innerJoin("users", "users.id", "sessions.user_id")
    .select([
      "users.id",
      "users.display_name",
      "users.email",
      "users.role",
      "sessions.last_activity_at",
    ])
    .where("sessions.id_hash", "=", idHash)
    .where("users.deactivated_at", "is", null)
    .executeTakeFirst();
  if (row === undefined) return undefined;

  if (now.getTime() - row.last_activity_at.getTime() > IDLE_LIMIT_MS) {
    await db.deleteFrom("sessions").where("id_hash", "=", idHash).execute();
    return undefined;
  }

  let lastActivityAt = row.last_activity_at;
  if (activity && now > lastActivityAt) {
    // Only ever forward, so a slower concurrent request can't shorten the session.
    await db
      .updateTable("sessions")
      .set({ last_activity_at: now })
      .where("id_hash", "=", idHash)
      .where("last_activity_at", "<", now)
      .execute();
    lastActivityAt = now;
  }
  return {
    user: toUser(row),
    idleExpiresAt: new Date(lastActivityAt.getTime() + IDLE_LIMIT_MS),
  };
}

/** Ends one session. The User's other sessions are untouched. */
export async function endSession(db: Db, sessionId: string): Promise<void> {
  if (!SESSION_ID_PATTERN.test(sessionId)) return;
  await db.deleteFrom("sessions").where("id_hash", "=", hashSessionId(sessionId)).execute();
}
