import { CSRF_HEADER, CSRF_HEADER_VALUE, type Role, type User } from "@customcrm/shared";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/database.ts";
import { missingCsrfHeader, roleRequired, unauthorized } from "../http/errors.ts";
import { findSessionUser } from "./sessions.ts";

export const SESSION_COOKIE = "crm_session";

/**
 * Who may call a route: anyone ("public"), or a signed-in User with at least this Role.
 * An Admin can do everything a Member can. Every route must declare it; the app refuses to
 * start otherwise, so the rule for each route is always written next to the route.
 */
export type Access = "public" | Role;

/** Each Role and the Roles it includes. */
const GRANTS: Record<Role, readonly Role[]> = {
  member: ["member"],
  admin: ["member", "admin"],
};

declare module "fastify" {
  interface FastifyContextConfig {
    access?: Access;
  }
  interface FastifyRequest {
    /** The signed-in User; always null on public routes. */
    user: User | null;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Runs before every request:
 * 1. Data-changing requests must carry the CSRF header (works together with SameSite=Lax).
 * 2. Routes that aren't public resolve the session cookie to the signed-in User, or answer 401.
 * 3. A User whose Role doesn't include the route's required Role gets 403.
 */
export function registerGuard(app: FastifyInstance, db: Db): void {
  app.decorateRequest("user", null);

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
    const user = sessionId === undefined ? undefined : await findSessionUser(db, sessionId);
    if (user === undefined) throw unauthorized();
    if (!GRANTS[user.role].includes(access)) throw roleRequired(access);
    request.user = user;
  });
}

/** The signed-in User on a route that requires one. */
export function signedInUser(request: { user: User | null }): User {
  if (request.user === null) throw unauthorized();
  return request.user;
}
