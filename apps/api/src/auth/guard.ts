import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  IDLE_EXPIRES_IN_HEADER,
  roleIncludes,
  roleSchema,
  type ProblemName,
  type Role,
  type SessionStatus,
  type User,
} from "@customcrm/shared";
import type { FastifyInstance } from "fastify";
import {
  accessCheckUnavailable,
  csrfHeaderMissing,
  noSession,
  roleRequired,
} from "../http/errors.ts";
import { declareProblems } from "../http/problem.ts";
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
    const access = route.config?.access;
    if (access === undefined) {
      throw new Error(`Route ${String(route.method)} ${route.url} must declare its access`);
    }
    declareProblems(route, guardProblems(route.method, access));
  });

  app.addHook("onRequest", async (request, reply) => {
    if (!SAFE_METHODS.has(request.method) && request.headers[CSRF_HEADER] !== CSRF_HEADER_VALUE) {
      throw csrfHeaderMissing();
    }
    if (request.is404) return;

    // Undeclared access is refused at startup; this fallback only keeps the check fail-closed.
    const access = request.routeOptions.config.access ?? "admin";
    if (access === "public") return;

    const sessionId = request.cookies[SESSION_COOKIE];
    if (sessionId === undefined) throw noSession();
    const session = await sessions.resume(sessionId, {
      activity: request.routeOptions.config.activity ?? true,
      log: request.log,
    });
    if (session.status === "ended") throw noSession();
    if (session.status === "entra-unavailable") throw accessCheckUnavailable();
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
  if (request.user === null || request.idleExpiresInSeconds === null) throw noSession();
  return { user: request.user, idleExpiresInSeconds: request.idleExpiresInSeconds };
}

/** The problems the guard itself can answer a route's requests with. */
function guardProblems(method: string | string[], access: Access): ProblemName[] {
  const problems: ProblemName[] = [];
  const methods = Array.isArray(method) ? method : [method];
  if (methods.some((m) => !SAFE_METHODS.has(m))) problems.push("csrf-header-missing");
  if (access === "public") return problems;
  problems.push("no-session", "access-check-unavailable");
  // Only a route some Role may not use can be refused for the Role.
  if (roleSchema.options.some((role) => !roleIncludes(role, access))) {
    problems.push("role-required");
  }
  return problems;
}
