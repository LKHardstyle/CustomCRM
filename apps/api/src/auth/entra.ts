import type { Role } from "@customcrm/shared";

/**
 * The CRM's connection to Microsoft Entra ID (see ADR 0002). The app only ever talks to Entra
 * through this interface: production passes the OIDC implementation, tests pass a fake.
 */

/** Who someone is, as Entra reports them. */
export interface EntraIdentity {
  /** The permanent Entra object ID: the only thing that identifies a User. */
  entraObjectId: string;
  displayName: string;
  /** Lower-case. Can change over time. */
  email: string;
  /** Which of the CRM's configured groups they are in. Other groups are left out. */
  groupIds: readonly string[];
}

/**
 * What must be kept between sending a User to Entra and their return, bound to their browser.
 * All three are secrets of this one sign-in.
 */
export interface PendingSignIn {
  /** Ties Entra's answer to this sign-in (against forged callbacks). */
  state: string;
  /** Ties the ID token to this sign-in (against replayed tokens). */
  nonce: string;
  /** PKCE: proves that whoever redeems the code started this sign-in. */
  codeVerifier: string;
}

export type RecheckResult =
  | { access: "granted"; identity: EntraIdentity; refreshToken: string }
  /** The User no longer has access: disabled or deleted in Entra, or unassigned from the app. */
  | { access: "lost" }
  /**
   * Entra won't renew this session but says nothing about access (a password change, a sign-in
   * policy, revoked sessions): the User must sign in again.
   */
  | { access: "sign-in-again" };

export interface EntraConnection {
  /** Where to send the User to sign in, and what to keep until they return. */
  beginSignIn(): Promise<{ url: string; pending: PendingSignIn }>;
  /** Redeems the code Entra sent back. Throws EntraRejected or EntraUnavailable. */
  completeSignIn(
    code: string,
    pending: PendingSignIn,
  ): Promise<{ identity: EntraIdentity; refreshToken: string }>;
  /** Asks Entra whether a session is still good. Throws EntraUnavailable on an outage. */
  recheck(refreshToken: string): Promise<RecheckResult>;
}

/** Sign-in through Entra ID: the connection, the two groups, and the secret for sealing. */
export interface EntraSignIn {
  connection: EntraConnection;
  /** Members of this group may use the CRM. */
  crmGroupId: string;
  /** Members of this group who are also in the CRM group are Admins. */
  adminGroupId: string;
  /** Seals the refresh tokens and the sign-in cookie. */
  sessionSecret: string;
}

/**
 * The access rule (ADR 0002): only CRM-group members get in; they are Admins if also in the
 * admin group. Being only in the admin group gives no access.
 */
export function roleFromGroups(
  groupIds: readonly string[],
  groups: Pick<EntraSignIn, "crmGroupId" | "adminGroupId">,
): Role | undefined {
  if (!groupIds.includes(groups.crmGroupId)) return undefined;
  return groupIds.includes(groups.adminGroupId) ? "admin" : "member";
}

/** Entra answered, and the answer means no: a bad code, or a token that fails its checks. */
export class EntraRejected extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "EntraRejected";
  }
}

/** Entra could not be reached, failed, or the CRM is misconfigured for it. Try again later. */
export class EntraUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "EntraUnavailable";
  }
}
