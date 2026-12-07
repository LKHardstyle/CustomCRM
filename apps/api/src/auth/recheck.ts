import type { User } from "@customcrm/shared";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/database.ts";
import { entraUnavailable } from "../http/errors.ts";
import { EntraUnavailable } from "./entra.ts";
import { roleFromGroups, type EntraSignIn } from "./routes.ts";
import { createRefreshTokenBox } from "./secret-box.ts";
import {
  claimRecheck,
  deactivateUser,
  endRecheckedSession,
  applyRecheck,
  releaseRecheck,
  type ResumedSession,
} from "./sessions.ts";

/** How long a session goes before the server asks Entra again whether its User has access. */
export const RECHECK_INTERVAL_MS = 10 * 60_000;

/**
 * Brings a resumed session up to date with Entra if its last check is more than the recheck
 * interval old. Returns the User as they are now, or undefined if the session has ended.
 * Throws a 503 problem if Entra can't be reached; the session is kept and the recheck stays due.
 */
export type Recheck = (
  session: ResumedSession,
  now: Date,
  log: FastifyBaseLogger,
) => Promise<User | undefined>;

export function createRecheck(db: Db, entra: EntraSignIn): Recheck {
  const refreshTokenBox = createRefreshTokenBox(entra.sessionSecret);

  return async (session, now, log) => {
    const state = session.recheck;
    if (state.refreshTokenEncrypted === null) return session.user;
    if (now.getTime() - state.lastRecheckAt.getTime() <= RECHECK_INTERVAL_MS) return session.user;
    // Another request is already rechecking this session.
    if (!(await claimRecheck(db, state, now))) return session.user;

    const refreshToken = refreshTokenBox.open(state.refreshTokenEncrypted);
    if (refreshToken === undefined) {
      // Sealed with another session secret: this session can't be checked, so it ends.
      log.warn("A session's refresh token could not be read; the session ends");
      await endRecheckedSession(db, state);
      return undefined;
    }
    let result;
    try {
      result = await entra.connection.recheck(refreshToken);
    } catch (error) {
      await releaseRecheck(db, state, now);
      if (!(error instanceof EntraUnavailable)) throw error;
      // The session is kept, so an Entra outage doesn't sign everyone out.
      log.error({ reason: `${error.name}: ${error.message}` }, "Entra unavailable for the recheck");
      throw entraUnavailable();
    }
    const role =
      result.access === "granted" ? roleFromGroups(result.identity.groupIds, entra) : undefined;
    if (result.access === "ended" || role === undefined) {
      // Disabled, deleted, or removed from the CRM group: every session of the User ends.
      await deactivateUser(db, state.entraObjectId);
      return undefined;
    }
    const { identity } = result;
    return applyRecheck(
      db,
      state,
      {
        entraObjectId: identity.entraObjectId,
        displayName: identity.displayName,
        email: identity.email,
        role,
      },
      refreshTokenBox.seal(result.refreshToken),
    );
  };
}
