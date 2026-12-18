import { z } from "zod";

/**
 * RFC 9457 "Problem Details for HTTP APIs". Every non-2xx API answer is a problem, and every
 * problem has a type, so the client tells problems apart by type, never by status or title.
 */

/*
 * To add a kind of problem:
 * 1. Here: its name in `problemNameSchema`, its status in `PROBLEM_STATUS`, its schema in
 *    `problemSchemas`, and that schema in `problemSchema`'s list (a test fails if it's missing).
 * 2. apps/api/src/http/errors.ts: a function that builds it.
 * 3. Every route that answers with it lists it in its `problems` (apps/api/src/http/problem.ts);
 *    one that doesn't fails the request in tests.
 */

/** Every kind of problem the API answers with. Code uses these short names. */
export const problemNameSchema = z.enum([
  /** The request itself is malformed or invalid (validation, bad JSON, too large, …). */
  "invalid-request",
  /** There is no active Session. */
  "no-session",
  /** The User's Role doesn't allow this. */
  "role-required",
  /** A data-changing request without the CSRF header. */
  "csrf-header-missing",
  /** Only a User who took part in an Interaction may change it. */
  "not-a-participant",
  /**
   * Only an Admin or a current Owner of a Company may change its Owners, and a Member can never
   * make themselves one (ADR 0006).
   */
  "cannot-change-owners",
  /**
   * Only the Users a Follow-up is for, its Company's Owners and Admins may edit it or mark it
   * Done (ADR 0006, as amended).
   */
  "cannot-change-follow-up",
  /** Only the Company's current Owners and Admins may win or lose its Deals (ADR 0006). */
  "cannot-decide-deal",
  /** No such record (or route). */
  "not-found",
  /** Someone else changed the record since it was loaded. */
  "stale-version",
  /** A name or email address that must be unique is already in use. */
  "duplicate",
  /** A restore would bring back a record whose name or email address an active record uses. */
  "restore-clash",
  /** A restore of an Interaction whose Company is archived: the Company has to be restored first. */
  "company-archived",
  /** A Stage that an open Deal stands in, or the last Stage, can't be removed. */
  "cannot-remove-stage",
  /** A won or lost Deal can't be edited, moved, won or lost again. */
  "deal-decided",
  /** An ongoing Contract that has ended (its last line removed) can't be changed any more. */
  "contract-ended",
  /**
   * Two Supplies that a Contract both lists can't be merged: the Contract would list one Supply
   * twice. One of its lines has to go first.
   */
  "supplies-on-one-contract",
  "rate-limited",
  "internal-error",
  /** Sign-in can't start right now. */
  "sign-in-unavailable",
  /** The Session's recheck with Entra can't be done right now. */
  "access-check-unavailable",
]);
export type ProblemName = z.infer<typeof problemNameSchema>;

/**
 * The status of each problem. Only invalid-request varies: it keeps the status the framework
 * chose (400, 413, 415, …); this is the usual one.
 */
export const PROBLEM_STATUS = {
  "invalid-request": 400,
  "no-session": 401,
  "role-required": 403,
  "csrf-header-missing": 403,
  "not-a-participant": 403,
  "cannot-change-owners": 403,
  "cannot-change-follow-up": 403,
  "cannot-decide-deal": 403,
  "not-found": 404,
  "stale-version": 409,
  duplicate: 409,
  "restore-clash": 409,
  "company-archived": 409,
  "cannot-remove-stage": 409,
  "deal-decided": 409,
  "contract-ended": 409,
  "supplies-on-one-contract": 409,
  "rate-limited": 429,
  "internal-error": 500,
  "sign-in-unavailable": 503,
  "access-check-unavailable": 503,
} as const satisfies Record<ProblemName, number>;

/** The `type` of a problem on the wire: an absolute URI, as RFC 9457 asks. */
export type ProblemType<N extends ProblemName = ProblemName> = `urn:customcrm:problem:${N}`;

export function problemType<N extends ProblemName>(name: N): ProblemType<N> {
  return `urn:customcrm:problem:${name}` as const;
}

/** The short name of a problem type from the wire, or undefined if it isn't one of ours. */
export function problemNameOf(type: string): ProblemName | undefined {
  const prefix = "urn:customcrm:problem:";
  if (!type.startsWith(prefix)) return undefined;
  return problemNameSchema.safeParse(type.slice(prefix.length)).data;
}

/** A field the problem is about, as a JSON Pointer into the request body ("" is the whole body). */
export const fieldErrorSchema = z.object({ path: z.string(), message: z.string() });
const fieldErrorsSchema = z.array(fieldErrorSchema).min(1);

const common = {
  title: z.string(),
  detail: z.string().optional(),
  instance: z.string().optional(),
};

function fixed<N extends ProblemName>(name: N) {
  return z.object({
    type: z.literal(problemType(name)),
    status: z.literal(PROBLEM_STATUS[name]),
    ...common,
  });
}

const problemSchemas = {
  "invalid-request": z.object({
    type: z.literal(problemType("invalid-request")),
    status: z.number().int().min(400).max(499),
    ...common,
    errors: fieldErrorsSchema,
  }),
  "no-session": fixed("no-session"),
  "role-required": fixed("role-required"),
  "csrf-header-missing": fixed("csrf-header-missing"),
  "not-a-participant": fixed("not-a-participant"),
  "cannot-change-owners": fixed("cannot-change-owners"),
  "cannot-change-follow-up": fixed("cannot-change-follow-up"),
  "cannot-decide-deal": fixed("cannot-decide-deal"),
  "not-found": fixed("not-found"),
  "stale-version": fixed("stale-version"),
  duplicate: fixed("duplicate").extend({ errors: fieldErrorsSchema }),
  "restore-clash": fixed("restore-clash").extend({
    /** The active record it clashes with, which has to be sorted out first. */
    clash: z.object({
      record: z.enum(["company", "contact-person"]),
      id: z.uuid(),
      name: z.string(),
    }),
  }),
  "company-archived": fixed("company-archived"),
  "cannot-remove-stage": fixed("cannot-remove-stage"),
  "deal-decided": fixed("deal-decided"),
  "contract-ended": fixed("contract-ended"),
  "supplies-on-one-contract": fixed("supplies-on-one-contract"),
  "rate-limited": fixed("rate-limited"),
  "internal-error": fixed("internal-error"),
  "sign-in-unavailable": fixed("sign-in-unavailable"),
  "access-check-unavailable": fixed("access-check-unavailable"),
} satisfies Record<ProblemName, z.ZodObject>;

export const problemSchema = z.discriminatedUnion("type", [
  problemSchemas["invalid-request"],
  problemSchemas["no-session"],
  problemSchemas["role-required"],
  problemSchemas["csrf-header-missing"],
  problemSchemas["not-a-participant"],
  problemSchemas["cannot-change-owners"],
  problemSchemas["cannot-change-follow-up"],
  problemSchemas["cannot-decide-deal"],
  problemSchemas["not-found"],
  problemSchemas["stale-version"],
  problemSchemas.duplicate,
  problemSchemas["restore-clash"],
  problemSchemas["company-archived"],
  problemSchemas["cannot-remove-stage"],
  problemSchemas["deal-decided"],
  problemSchemas["contract-ended"],
  problemSchemas["supplies-on-one-contract"],
  problemSchemas["rate-limited"],
  problemSchemas["internal-error"],
  problemSchemas["sign-in-unavailable"],
  problemSchemas["access-check-unavailable"],
]);
export type Problem = z.infer<typeof problemSchema>;

/** A problem of one kind, with what that kind carries (such as a duplicate's field errors). */
export type ProblemOf<N extends ProblemName> = Extract<Problem, { type: ProblemType<N> }>;

/** Whether a problem is of this kind. */
export function isProblem<N extends ProblemName>(
  problem: Problem | undefined,
  name: N,
): problem is ProblemOf<N> {
  return problem?.type === problemType(name);
}

/**
 * Response schemas for a route that can answer with these problems: one per status, accepting
 * exactly the named problems with that status.
 */
export function problemResponses(names: readonly ProblemName[]): Record<number, z.ZodType> {
  const byStatus = new Map<number, (typeof problemSchemas)[ProblemName][]>();
  for (const name of new Set(names)) {
    const status = PROBLEM_STATUS[name];
    byStatus.set(status, [...(byStatus.get(status) ?? []), problemSchemas[name]]);
  }
  const responses: Record<number, z.ZodType> = {};
  for (const [status, [first, ...rest]] of byStatus) {
    if (first === undefined) continue;
    responses[status] = rest.length === 0 ? first : z.discriminatedUnion("type", [first, ...rest]);
  }
  return responses;
}
