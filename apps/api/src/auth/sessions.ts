import { createHash, randomBytes } from "node:crypto";
import type { DevSignInData, User } from "@customcrm/shared";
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
 * Starts a session and returns its opaque ID, which only the User's browser ever holds.
 * Sessions from Entra keep the (already encrypted) refresh token for the recheck.
 */
export async function startSession(
  db: Db,
  userId: string,
  refreshTokenEncrypted: Buffer | null = null,
): Promise<string> {
  const sessionId = randomBytes(32).toString("base64url");
  await db
    .insertInto("sessions")
    .values({
      id_hash: hashSessionId(sessionId),
      user_id: userId,
      refresh_token_encrypted: refreshTokenEncrypted,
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

/** The active User behind a session ID, or undefined if there is no such session. */
export async function findSessionUser(db: Db, sessionId: string): Promise<User | undefined> {
  if (!SESSION_ID_PATTERN.test(sessionId)) return undefined;
  const row = await db
    .selectFrom("sessions")
    .innerJoin("users", "users.id", "sessions.user_id")
    .select(["users.id", "users.display_name", "users.email", "users.role"])
    .where("sessions.id_hash", "=", hashSessionId(sessionId))
    .where("users.deactivated_at", "is", null)
    .executeTakeFirst();
  return row === undefined ? undefined : toUser(row);
}

/** Ends one session. The User's other sessions are untouched. */
export async function endSession(db: Db, sessionId: string): Promise<void> {
  if (!SESSION_ID_PATTERN.test(sessionId)) return;
  await db.deleteFrom("sessions").where("id_hash", "=", hashSessionId(sessionId)).execute();
}
