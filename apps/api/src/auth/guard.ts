import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  roleIncludes,
  type Role,
  type User,
} from "@customcrm/shared";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/database.ts";
import { missingCsrfHeader, roleRequired, unauthorized } from "../http/errors.ts";
import type { Recheck } from "./recheck.ts";
import { resumeSession, type ActiveSession } from "./sessions.ts";

export const SESSION_COOKIE = "crm_session";

/**
 * Who may call a route: anyone ("public"), or a signed-in User with at least this Role.
 * An Admin can do everything a Member can. Every route must declare it; the app refuses to
 * start otherwise, so the rule for each route is always written next to the route.
 */
export type Access = "public" | Role;

declare module "fastify" {
  interface FastifyContextConfig {
    access?: Access;
    /**
     * Whether a request to this route counts as activity for the idle limit. Every
     * authenticated request does, unless its route sets this to false.
     */
    activity?: boolean;
  }
  interface FastifyRequest {
    /** The signed-in User; always null on public routes. */
    user: User | null;
    /** When the User's session ends unless there is activity; null on public routes. */
    idleExpiresAt: Date | null;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Runs before every request:
 * 1. Data-changing requests must carry the CSRF header (works together with SameSite=Lax).
 * 2. Routes that aren't public resolve the session cookie to the signed-in User, or answer 401.
 *    A session idle for more than the idle limit is ended (401); otherwise the request counts
 *    as activity, even if it is then refused.
 * 3. A User whose Role doesn't include the route's required Role gets 403.
 */
export function registerGuard(
  app: FastifyInstance,
  db: Db,
  clock: () => Date,
  recheck?: Recheck,
): void {
  app.decorateRequest("user", null);
  app.decorateRequest("idleExpiresAt", null);

  app.addHook("onRoute", (route) => {
    if (route.config?.access === undefined) {
      throw new Error(`Route ${String(route.method)} ${route.url} must declare its access`);
    }
  });

  app.addHook("onRequest", async (request) => {
    if (!SAFE_METHODS.has(request.method) && request.headers[CSRF_HEADER] !== CSRF_HEADER_VALUE) {
      throw missingCsrfHeader();
    }
    if (request.is404) return;

    // Undeclared access is refused at startup; this fallback only keeps the check fail-closed.
    const access = request.routeOptions.config.access ?? "admin";
    if (access === "public") return;

    const sessionId = request.cookies[SESSION_COOKIE];
    const now = clock();
    const session =
      sessionId === undefined
        ? undefined
        : await resumeSession(db, sessionId, now, {
            activity: request.routeOptions.config.activity ?? true,
          });
    if (session === undefined) throw unauthorized();
    const user = recheck === undefined ? session.user : await recheck(session, now, request.log);
    if (user === undefined) throw unauthorized();
    if (!roleIncludes(user.role, access)) throw roleRequired(access);
    request.user = user;
    request.idleExpiresAt = session.idleExpiresAt;
  });
}

/** The signed-in User's session on a route that requires one. */
export function signedInSession(request: {
  user: User | null;
  idleExpiresAt: Date | null;
}): ActiveSession {
  if (request.user === null || request.idleExpiresAt === null) throw unauthorized();
  return { user: request.user, idleExpiresAt: request.idleExpiresAt };
}

/** The signed-in User on a route that requires one. */
export function signedInUser(request: { user: User | null }): User {
  if (request.user === null) throw unauthorized();
  return request.user;
}
