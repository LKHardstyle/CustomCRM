import type { ProblemName } from "@customcrm/shared";
import type { FastifyRequest } from "fastify";
import type { Actor } from "./actor.ts";
import { signedInSession, type Access } from "./guard.ts";

/** Who may call a route, and the problems it answers with besides the guard's. */
interface RouteAccess {
  access: Access;
  problems: ProblemName[];
}

/** Route config. Every User (a Member or above) works with the records. */
export const member = (...problems: ProblemName[]): RouteAccess => ({ access: "member", problems });

/**
 * Route config for what only Admins may do whatever the record, such as keeping the Catalogue.
 * The guard refuses every Member with 403 (`role-required`) before the request is read.
 */
export const admin = (...problems: ProblemName[]): RouteAccess => ({ access: "admin", problems });

/**
 * Route config for what needs an Admin's powers at the record's Company: archiving and restoring
 * (ADR 0006). Any User may call it; whether they are an Admin or one of the Company's current
 * Owners depends on the record, so the repository checks it in the transaction of the change and
 * refuses everyone else with 403 (`role-required`).
 */
export const adminPowers = (...problems: ProblemName[]): RouteAccess =>
  member("role-required", ...problems);

/** The signed-in User, who is the author of any change the request makes. */
export const userId = (request: FastifyRequest): string => signedInSession(request).user.id;

/**
 * The signed-in User and their Role, for checks that depend on both and on the record, such as
 * changing Owners, archiving and restoring, and reading archived records.
 */
export const actor = (request: FastifyRequest): Actor => {
  const { user } = signedInSession(request);
  return { id: user.id, role: user.role };
};
