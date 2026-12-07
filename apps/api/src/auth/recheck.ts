import type { User } from "@customcrm/shared";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/database.ts";
import { entraUnavailable } from "../http/errors.ts";
import {
  EntraRejected,
  EntraUnavailable,
  roleFromGroups,
  type EntraSignIn,
  type RecheckResult,
} from "./entra.ts";
import { createRefreshTokenBox } from "./secret-box.ts";
import {
  applyRecheck,
  claimRecheck,
  deactivateUser,
  endUncheckableSession,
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
    const state = session.recheckState;
    if (state.refreshTokenEncrypted === null) return session.user;
    if (now.getTime() - state.lastRecheckAt.getTime() <= RECHECK_INTERVAL_MS) return session.user;
    // Another request is already rechecking this session.
    if (!(await claimRecheck(db, state, now))) return session.user;

    /** This session can't be checked any more, so it ends. The User's other sessions don't. */
    const endUncheckable = async (reason: string): Promise<undefined> => {
      log.warn({ reason }, "The session could not be rechecked and ends");
      await endUncheckableSession(db, state);
      return undefined;
    };

    const refreshToken = refreshTokenBox.open(state.refreshTokenEncrypted);
    if (refreshToken === undefined) {
      return endUncheckable("The refresh token was sealed with another session secret");
    }

    let result: RecheckResult;
    try {
      result = await entra.connection.recheck(refreshToken);
    } catch (error) {
      if (error instanceof EntraRejected) {
        return endUncheckable(`${error.name}: ${error.message}`);
      }
      await releaseRecheck(db, state, now);
      if (!(error instanceof EntraUnavailable)) throw error;
      // The session is kept, so an Entra outage doesn't sign everyone out.
      log.error({ reason: `${error.name}: ${error.message}` }, "Entra unavailable for the recheck");
      throw entraUnavailable();
    }

    if (result.access === "sign-in-again") {
      return endUncheckable("Entra asks the User to sign in again");
    }
    if (result.access === "granted" && result.identity.entraObjectId !== state.entraObjectId) {
      return endUncheckable("Entra reported another User for this session");
    }
    const role =
      result.access === "granted" ? roleFromGroups(result.identity.groupIds, entra) : undefined;
    if (result.access === "lost" || role === undefined) {
      // Disabled, deleted, unassigned from the app, or removed from the CRM group: every session
      // of the User ends.
      await deactivateUser(db, state.entraObjectId);
      return undefined;
    }
    const { identity } = result;
    return applyRecheck(
      db,
      state,
      { displayName: identity.displayName, email: identity.email, role },
      refreshTokenBox.seal(result.refreshToken),
    );
  };
}
