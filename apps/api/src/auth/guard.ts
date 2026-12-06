import { CSRF_HEADER, CSRF_HEADER_VALUE, type User } from "@customcrm/shared";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/database.ts";
import { missingCsrfHeader, unauthorized } from "../http/errors.ts";
import { findSessionUser } from "./sessions.ts";

export const SESSION_COOKIE = "crm_session";

/**
 * Who may call a route. Every route requires a signed-in User unless it declares otherwise,
 * so forgetting the declaration fails closed.
 */
export type Access = "public" | "signed-in";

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
 */
export function registerGuard(app: FastifyInstance, db: Db): void {
  app.decorateRequest("user", null);

  app.addHook("onRequest", async (request) => {
    if (!SAFE_METHODS.has(request.method) && request.headers[CSRF_HEADER] !== CSRF_HEADER_VALUE) {
      throw missingCsrfHeader();
    }
    if (request.is404) return;

    const access = request.routeOptions.config.access ?? "signed-in";
    if (access === "public") return;

    const sessionId = request.cookies[SESSION_COOKIE];
    const user = sessionId === undefined ? undefined : await findSessionUser(db, sessionId);
    if (user === undefined) throw unauthorized();
    request.user = user;
  });
}

/** The signed-in User on a route that requires one. */
export function signedInUser(request: { user: User | null }): User {
  if (request.user === null) throw unauthorized();
  return request.user;
}
