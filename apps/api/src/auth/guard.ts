import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  IDLE_EXPIRES_IN_HEADER,
  roleIncludes,
  type Role,
  type SessionStatus,
  type User,
} from "@customcrm/shared";
import type { FastifyInstance } from "fastify";
import { entraUnavailable, missingCsrfHeader, roleRequired, unauthorized } from "../http/errors.ts";
import type { Sessions } from "./sessions.ts";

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
    /** Seconds until the User's Session ends unless there is activity; null on public routes. */
    idleExpiresInSeconds: number | null;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Runs before every request:
 * 1. Data-changing requests must carry the CSRF header (works together with SameSite=Lax).
 * 2. Routes that aren't public resume the Session in the cookie: 401 if it has ended, 503 if
 *    Entra can't be reached for its recheck. The request counts as activity, even if it is then
 *    refused, unless its route says otherwise. Every answer from here on carries the time left
 *    until the idle limit (IDLE_EXPIRES_IN_HEADER).
 * 3. A User whose Role doesn't include the route's required Role gets 403.
 */
export function registerGuard(app: FastifyInstance, sessions: Sessions): void {
  app.decorateRequest("user", null);
  app.decorateRequest("idleExpiresInSeconds", null);

  app.addHook("onRoute", (route) => {
    if (route.config?.access === undefined) {
      throw new Error(`Route ${String(route.method)} ${route.url} must declare its access`);
    }
  });

  app.addHook("onRequest", async (request, reply) => {
    if (!SAFE_METHODS.has(request.method) && request.headers[CSRF_HEADER] !== CSRF_HEADER_VALUE) {
      throw missingCsrfHeader();
    }
    if (request.is404) return;

    // Undeclared access is refused at startup; this fallback only keeps the check fail-closed.
    const access = request.routeOptions.config.access ?? "admin";
    if (access === "public") return;

    const sessionId = request.cookies[SESSION_COOKIE];
    if (sessionId === undefined) throw unauthorized();
    const session = await sessions.resume(sessionId, {
      activity: request.routeOptions.config.activity ?? true,
      log: request.log,
    });
    if (session.status === "ended") throw unauthorized();
    if (session.status === "entra-unavailable") throw entraUnavailable();
    // From here on the answer comes from an active Session, refused or not: tell the time left.
    reply.header(IDLE_EXPIRES_IN_HEADER, String(session.idleExpiresInSeconds));
    if (!roleIncludes(session.user.role, access)) throw roleRequired(access);
    request.user = session.user;
    request.idleExpiresInSeconds = session.idleExpiresInSeconds;
  });
}

/** The signed-in User's Session on a route that requires one. */
export function signedInSession(request: {
  user: User | null;
  idleExpiresInSeconds: number | null;
}): SessionStatus {
  if (request.user === null || request.idleExpiresInSeconds === null) throw unauthorized();
  return { user: request.user, idleExpiresInSeconds: request.idleExpiresInSeconds };
}
