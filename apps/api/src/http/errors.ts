import {
  problemType,
  roleLabels,
  type Problem,
  type ProblemOf,
  type Role,
} from "@customcrm/shared";
import { STATUS_CODES } from "node:http";

/** The fields a problem is about, each with a message safe to show. */
export type FieldErrors = ProblemOf<"duplicate">["errors"];

/**
 * An error that is safe to show to the client, as the typed problem it answers with. Anything
 * else becomes an internal-error problem.
 */
export class HttpProblem extends Error {
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.detail ?? problem.title);
    this.name = "HttpProblem";
    this.problem = problem;
  }
}

/** The request itself is malformed or invalid; `status` is the framework's (400, 413, 415, …). */
export const invalidRequest = (status: number, errors: FieldErrors): HttpProblem =>
  new HttpProblem({
    type: problemType("invalid-request"),
    title: STATUS_CODES[status] ?? "Bad Request",
    status,
    detail: "The request is invalid.",
    errors,
  });

export const noSession = (): HttpProblem =>
  new HttpProblem({
    type: problemType("no-session"),
    title: "Unauthorized",
    status: 401,
    detail: "You are not signed in, or your session has ended.",
  });

export const roleRequired = (role: Role): HttpProblem =>
  new HttpProblem({
    type: problemType("role-required"),
    title: "Forbidden",
    status: 403,
    detail: `Only a User with the ${roleLabels[role]} Role can do this. Ask one if it needs doing.`,
  });

/**
 * What needs an Admin's powers at a Company (archiving, restoring), asked by a Member who isn't
 * one of its Owners (ADR 0006). The same problem as a Role that isn't enough, as before Owners.
 */
export const ownerOrAdminRequired = (): HttpProblem =>
  new HttpProblem({
    type: problemType("role-required"),
    title: "Forbidden",
    status: 403,
    detail: "Only an Admin or one of this Company's Owners can do this.",
  });

/**
 * Adding a Supply, or a name to one, asked by a Member who owns no Company: only Owners, who
 * enter supplier Contracts, and Admins may.
 */
export const ownerOfACompanyRequired = (): HttpProblem =>
  new HttpProblem({
    type: problemType("role-required"),
    title: "Forbidden",
    status: 403,
    detail: "Only an Admin or an Owner of a Company can add Supplies and their names.",
  });

export const csrfHeaderMissing = (): HttpProblem =>
  new HttpProblem({
    type: problemType("csrf-header-missing"),
    title: "Forbidden",
    status: 403,
    detail: "The request was refused. Reload the page and try again.",
  });

export const notAParticipant = (): HttpProblem =>
  new HttpProblem({
    type: problemType("not-a-participant"),
    title: "Forbidden",
    status: 403,
    detail: "Only a User who took part in this Interaction can change it.",
  });

/**
 * Only the Users a Follow-up is for, its Company's current Owners and Admins may edit it or mark
 * it Done (ADR 0006, as amended): not its creator for being that.
 */
export const cannotChangeFollowUp = (): HttpProblem =>
  new HttpProblem({
    type: problemType("cannot-change-follow-up"),
    title: "Forbidden",
    status: 403,
    detail:
      "Only the Users this Follow-up is for, an Owner of its Company or an Admin can change it.",
  });

/** Only the Company's current Owners and Admins may win or lose its Deals (ADR 0006). */
export const cannotDecideDeal = (): HttpProblem =>
  new HttpProblem({
    type: problemType("cannot-decide-deal"),
    title: "Forbidden",
    status: 403,
    detail: "Only an Owner of this Company or an Admin can win or lose its Deals. Ask an Owner.",
  });

/** Only an Admin or a current Owner may change a Company's Owners; `detail` says which rule. */
export const cannotChangeOwners = (detail: string): HttpProblem =>
  new HttpProblem({
    type: problemType("cannot-change-owners"),
    title: "Forbidden",
    status: 403,
    detail,
  });

export const notFound = (what: string): HttpProblem =>
  new HttpProblem({
    type: problemType("not-found"),
    title: "Not Found",
    status: 404,
    detail: `${what} does not exist or has been archived.`,
  });

/** For a restore: there is no such archived record (it may never have existed, or be active). */
export const notArchived = (what: string): HttpProblem =>
  new HttpProblem({
    type: problemType("not-found"),
    title: "Not Found",
    status: 404,
    detail: `${what} does not exist or is not archived.`,
  });

export const staleVersion = (): HttpProblem =>
  new HttpProblem({
    type: problemType("stale-version"),
    title: "Conflict",
    status: 409,
    detail: "Someone else changed this record since you loaded it. Reload and try again.",
  });

/** A unique value is already in use; `path` points at the field in the request body. */
export const duplicate = (path: string, message: string): HttpProblem =>
  new HttpProblem({
    type: problemType("duplicate"),
    title: "Conflict",
    status: 409,
    detail: message,
    errors: [{ path, message }],
  });

/** A restore would clash with this active record; `detail` says how, naming it. */
export const restoreClash = (
  clash: ProblemOf<"restore-clash">["clash"],
  detail: string,
): HttpProblem =>
  new HttpProblem({
    type: problemType("restore-clash"),
    title: "Conflict",
    status: 409,
    detail,
    clash,
  });

/** Restoring an Interaction or a Follow-up on its own while its Company is archived. */
export const companyArchived = (
  companyName: string,
  record: "Interaction" | "Follow-up" | "Deal" | "Contract",
): HttpProblem =>
  new HttpProblem({
    type: problemType("company-archived"),
    title: "Conflict",
    status: 409,
    detail: `${companyName} is archived. Restore ${companyName} first, then this ${record}.`,
  });

/** A won or lost Deal stays as it was: it can't be edited, moved, won or lost again. */
export const dealDecided = (state: "won" | "lost"): HttpProblem =>
  new HttpProblem({
    type: problemType("deal-decided"),
    title: "Conflict",
    status: 409,
    detail: `This Deal was ${state} and can't be changed. To try again, open a new Deal.`,
  });

/** A Stage can't be removed while an open Deal stands in it, nor if it is the last one. */
export const cannotRemoveStage = (detail: string): HttpProblem =>
  new HttpProblem({
    type: problemType("cannot-remove-stage"),
    title: "Conflict",
    status: 409,
    detail,
  });

/** An ongoing Contract that has ended can't be changed: no line can be added to it. */
export const contractEnded = (endDate: string): HttpProblem =>
  new HttpProblem({
    type: problemType("contract-ended"),
    title: "Conflict",
    status: 409,
    detail: `This Contract ended on ${endDate} and can't be changed. Enter a new Contract instead.`,
  });

/** A merge of two Supplies that a Contract both lists, at this Company. */
export const suppliesOnOneContract = (companyName: string): HttpProblem =>
  new HttpProblem({
    type: problemType("supplies-on-one-contract"),
    title: "Conflict",
    status: 409,
    detail: `A Contract with ${companyName} lists both Supplies. Remove one of its lines first.`,
  });

export const rateLimited = (): HttpProblem =>
  new HttpProblem({
    type: problemType("rate-limited"),
    title: "Too Many Requests",
    status: 429,
    detail: "Too many requests. Please wait a minute and try again.",
  });

/** `detail` is for developers only: never pass it anything a client must not see. */
export const internalError = (detail?: string): HttpProblem =>
  new HttpProblem({
    type: problemType("internal-error"),
    title: "Internal Server Error",
    status: 500,
    ...(detail === undefined ? {} : { detail }),
  });

export const signInUnavailable = (detail: string): HttpProblem =>
  new HttpProblem({
    type: problemType("sign-in-unavailable"),
    title: "Service Unavailable",
    status: 503,
    detail,
  });

export const accessCheckUnavailable = (): HttpProblem =>
  new HttpProblem({
    type: problemType("access-check-unavailable"),
    title: "Service Unavailable",
    status: 503,
    detail: "Your access can't be checked right now. Please try again in a few minutes.",
  });
