import { z } from "zod";
import { idSchema } from "./contacts.ts";

/** What a User may do. Every User has exactly one Role. */
export const roleSchema = z.enum(["member", "admin"]);
export type Role = z.infer<typeof roleSchema>;

export const roleLabels: Record<Role, string> = { member: "Member", admin: "Admin" };

/** Each Role and the Roles it includes: an Admin can do everything a Member can. */
const ROLE_INCLUDES: Record<Role, readonly Role[]> = {
  member: ["member"],
  admin: ["member", "admin"],
};

/** Whether a User with `role` may do what needs `required`. */
export function roleIncludes(role: Role, required: Role): boolean {
  return ROLE_INCLUDES[role].includes(required);
}

/**
 * Whether a User with `role` has an Admin's powers at every Company (ADR 0006): archiving, which
 * can't easily be undone, restoring, the Archived view, and choosing any Company's Owners. Only
 * the Admin Role has. A Member has them only at a Company they currently own, which depends on
 * the Company, so the API checks that against its Owners.
 */
export function hasAdminPowersEverywhere(role: Role): boolean {
  return roleIncludes(role, "admin");
}

/** The signed-in User, as the API shows them. */
export const userSchema = z.object({
  id: idSchema,
  displayName: z.string(),
  email: z.string(),
  role: roleSchema,
});
export type User = z.infer<typeof userSchema>;

/**
 * A session ends after this long without activity. There is no fixed maximum, so an active
 * User stays signed in as long as they keep working.
 */
export const IDLE_LIMIT_SECONDS = 60 * 60;

/**
 * Response header: whole seconds until the Session ends unless the User does something. The API
 * sends it with every answer to a request whose Session it found active, even one it refused,
 * so the web app never has to work out which requests count as activity.
 */
export const IDLE_EXPIRES_IN_HEADER = "x-crm-idle-expires-in";

/** The time left that the API reported in a response header, or undefined if there is none. */
export function readIdleExpiresIn(value: string | null): number | undefined {
  // The idle limit is an hour; 8 digits (over 3 years) is already more than the API ever sends.
  if (value === null || !/^\d{1,8}$/.test(value)) return undefined;
  return Number(value);
}

/** The web app warns the User this long before the idle limit. */
export const IDLE_WARNING_SECONDS = 5 * 60;

/** Answer of "who am I". */
export const sessionStatusSchema = z.object({
  user: userSchema,
  /** Time left until the session ends unless the User does something. */
  idleExpiresInSeconds: z.number().int().nonnegative(),
});
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

/**
 * Answer of "who am I": the Session, and the Companies the User owns, archived or not, so the web
 * app knows where they may archive and restore and whether to offer the Archived view (ADR 0006).
 */
export const meSchema = sessionStatusSchema.extend({ ownedCompanyIds: z.array(idSchema) });
export type Me = z.infer<typeof meSchema>;

/** Development sign-in: act as a chosen fake User with a chosen Role. */
export const devSignInSchema = z.strictObject({
  entraObjectId: z.string().trim().min(1).max(128),
  displayName: z.string().trim().min(1).max(200),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  role: roleSchema,
});
/** What a client sends. */
export type DevSignIn = z.input<typeof devSignInSchema>;
/** What the server works with after validation and normalisation. */
export type DevSignInData = z.output<typeof devSignInSchema>;

export const signInQuerySchema = z.strictObject({ returnTo: z.string().max(4096).optional() });

/**
 * Header every data-changing request must carry. Another website cannot set a custom header
 * on a cross-site request without a CORS preflight, which the API never grants.
 */
export const CSRF_HEADER = "x-crm-csrf";
export const CSRF_HEADER_VALUE = "1";

const MAX_RETURN_PATH = 2048;

/**
 * Where to send a User after sign-in. Only paths within this app are accepted, so a crafted
 * sign-in link can never forward someone to another site (open redirect). Anything else,
 * including a missing value, falls back to the start page.
 */
export function safeReturnPath(input: string | undefined): string {
  if (
    input === undefined ||
    input.length > MAX_RETURN_PATH ||
    !input.startsWith("/") ||
    input.startsWith("//") ||
    /[\\\p{Cc}]/u.test(input)
  ) {
    return "/";
  }
  // A single leading slash without backslashes or control characters can only be resolved
  // by a browser as a path on the current origin.
  return input;
}
