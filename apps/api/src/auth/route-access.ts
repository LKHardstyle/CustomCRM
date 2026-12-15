import { ARCHIVE_ROLE, roleIncludes, type ProblemName, type Role } from "@customcrm/shared";
import type { FastifyRequest } from "fastify";
import { signedInSession, type Access } from "./guard.ts";

/** Who may call a route, and the problems it answers with besides the guard's. */
interface RouteAccess {
  access: Access;
  problems: ProblemName[];
}

/**
 * Route config. Every User (a Member or above) works with the records; archiving, restoring and
 * the Archived view need the Role that can archive.
 */
export const member = (...problems: ProblemName[]): RouteAccess => ({ access: "member", problems });
export const archiver = (...problems: ProblemName[]): RouteAccess => ({
  access: ARCHIVE_ROLE,
  problems,
});

/** The signed-in User, who is the author of any change the request makes. */
export const userId = (request: FastifyRequest): string => signedInSession(request).user.id;

/** The signed-in User and their Role, for checks that depend on both, such as changing Owners. */
export const actor = (request: FastifyRequest): { id: string; role: Role } => {
  const { user } = signedInSession(request);
  return { id: user.id, role: user.role };
};

/** Archived records stay with the Role that can archive them: others are told they're gone. */
export const canSeeArchived = (request: FastifyRequest): boolean =>
  roleIncludes(signedInSession(request).user.role, ARCHIVE_ROLE);
