import { ARCHIVE_ROLE, roleIncludes, type ProblemName } from "@customcrm/shared";
import type { FastifyRequest } from "fastify";
import { signedInSession } from "./guard.ts";

/**
 * Route config: who may call a route, and the problems it answers with besides the guard's.
 * Every User (a Member or above) works with the records; archiving, restoring and the Archived
 * view need the Role that can archive.
 */
export const member = (...problems: ProblemName[]) => ({ access: "member" as const, problems });
export const archiver = (...problems: ProblemName[]) => ({ access: ARCHIVE_ROLE, problems });

/** The signed-in User, who is the author of any change the request makes. */
export const userId = (request: FastifyRequest): string => signedInSession(request).user.id;

/** Archived records stay with the Role that can archive them: others are told they're gone. */
export const canSeeArchived = (request: FastifyRequest): boolean =>
  roleIncludes(signedInSession(request).user.role, ARCHIVE_ROLE);
