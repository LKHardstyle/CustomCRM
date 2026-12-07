import { createHash, createPublicKey, randomBytes, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import {
  EntraRejected,
  EntraUnavailable,
  type EntraConnection,
  type EntraIdentity,
  type PendingSignIn,
  type RecheckResult,
} from "./entra.ts";

export interface EntraOidcSettings {
  /** The tenant's OpenID configuration, e.g. https://login.microsoftonline.com/<tenant>/v2.0/.well-known/openid-configuration */
  discoveryUrl: string;
  clientId: string;
  clientSecret: string;
  /** This CRM's callback, as registered in Entra. */
  redirectUrl: string;
  /** The groups whose membership matters (CRM group and admin group). */
  groupIds: readonly string[];
  /** Microsoft Graph, asked for group membership when the token can't carry all groups. */
  graphUrl?: string;
  fetch?: typeof fetch;
  /** Milliseconds since the epoch. */
  now?: () => number;
}

export type EntraOidcConnection = EntraConnection;

/**
 * Openid, profile and email for the ID token; offline_access for the refresh token used by the
 * recheck; GroupMember.Read.All so Graph can answer group membership when a User has too many
 * groups to fit in the token (groups overage). Both Graph scopes need admin consent once.
 */
const SCOPE = "openid profile email offline_access User.Read GroupMember.Read.All";
const TIMEOUT_MS = 10_000;
/** Tolerated clock difference between this server and Entra. */
const CLOCK_SKEW_SECONDS = 300;
/** Unknown signing keys trigger a fresh key download at most this often. */
const KEY_REFRESH_MS = 60_000;

const discoverySchema = z.object({
  issuer: z.string().min(1),
  authorization_endpoint: z.url({ protocol: /^https$/ }),
  token_endpoint: z.url({ protocol: /^https$/ }),
  jwks_uri: z.url({ protocol: /^https$/ }),
});
type Discovery = z.infer<typeof discoverySchema>;

const jwksSchema = z.object({
  keys: z.array(
    z.looseObject({ kty: z.string(), kid: z.string().optional(), use: z.string().optional() }),
  ),
});

const tokenSchema = z.object({
  id_token: z.string().min(1),
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
});
/** Entra adds numeric AADSTS codes to the OAuth error; they say more than the error alone. */
const tokenErrorSchema = z.object({
  error: z.string(),
  error_codes: z.array(z.number()).optional().catch(undefined),
});

/**
 * AADSTS codes that mean the User has lost access: disabled (50057), deleted (50034), or no
 * longer assigned to the app (50105). Any other refusal of a refresh token only means the User
 * must sign in again (a password change, a sign-in policy, revoked sessions, MFA required).
 */
const LOST_ACCESS_CODES = new Set([50057, 50034, 50105]);

const jwtHeaderSchema = z.object({ alg: z.literal("RS256"), kid: z.string().min(1) });

const claimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  exp: z.number(),
  nbf: z.number().optional(),
  nonce: z.string().optional(),
  oid: z.string().min(1).max(128),
  name: z.string().optional(),
  email: z.string().optional(),
  preferred_username: z.string().optional(),
  groups: z.array(z.string()).optional(),
  hasgroups: z.boolean().optional(),
  _claim_names: z.looseObject({ groups: z.string().optional() }).optional(),
});
type Claims = z.infer<typeof claimsSchema>;

const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

const graphGroupsSchema = z.object({ value: z.array(z.string()) });

/** Random, URL-safe, 256 bits. */
function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

function decodeJson(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new EntraRejected("The ID token is malformed");
  }
}

/**
 * Sign-in through Entra ID over plain OIDC: authorization code flow with PKCE, with a client
 * secret. No vendor SDK, so another OIDC provider is mostly a configuration change.
 */
export function createEntraOidcConnection(settings: EntraOidcSettings): EntraOidcConnection {
  const doFetch = settings.fetch ?? fetch;
  const now = settings.now ?? Date.now;
  const graphUrl = settings.graphUrl ?? "https://graph.microsoft.com/v1.0";

  async function call(url: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await doFetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new EntraUnavailable(`Entra could not be reached (${new URL(url).host})`);
    }
  }

  async function getJson<T extends z.ZodType>(schema: T, url: string): Promise<z.output<T>> {
    const res = await call(url, { headers: { accept: "application/json" } });
    if (!res.ok) throw new EntraUnavailable(`Entra answered ${String(res.status)} (${url})`);
    const parsed = schema.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success) throw new EntraUnavailable(`Entra's answer was not understood (${url})`);
    return parsed.data;
  }

  // Discovery is fetched once; a failure is forgotten so the next sign-in tries again.
  let discovery: Promise<Discovery> | undefined;
  function discover(): Promise<Discovery> {
    discovery ??= getJson(discoverySchema, settings.discoveryUrl).catch((error: unknown) => {
      discovery = undefined;
      throw error;
    });
    return discovery;
  }

  const keys = new Map<string, KeyObject>();
  let keysFetchedAt = Number.NEGATIVE_INFINITY;
  async function signingKey(kid: string): Promise<KeyObject> {
    const known = keys.get(kid);
    if (known !== undefined) return known;
    // Entra rotates its keys; an unknown key ID means downloading them again (rate-limited).
    if (now() - keysFetchedAt >= KEY_REFRESH_MS) {
      const jwks = await getJson(jwksSchema, (await discover()).jwks_uri);
      keysFetchedAt = now();
      keys.clear();
      for (const jwk of jwks.keys) {
        if (jwk.kty !== "RSA" || jwk.kid === undefined || (jwk.use ?? "sig") !== "sig") continue;
        try {
          keys.set(jwk.kid, createPublicKey({ key: jwk, format: "jwk" }));
        } catch {
          // An unusable key is skipped; tokens signed with it are rejected.
        }
      }
    }
    const key = keys.get(kid);
    if (key === undefined) throw new EntraRejected("The ID token is signed with an unknown key");
    return key;
  }

  /** Checks the ID token's signature and claims (OIDC Core 3.1.3.7). */
  async function verifyIdToken(token: string, expectedNonce: string | undefined): Promise<Claims> {
    const parts = token.split(".");
    const [header, payload, signature] = parts;
    if (
      parts.length !== 3 ||
      header === undefined ||
      payload === undefined ||
      signature === undefined
    ) {
      throw new EntraRejected("The ID token is malformed");
    }
    const parsedHeader = jwtHeaderSchema.safeParse(decodeJson(header));
    if (!parsedHeader.success) throw new EntraRejected("The ID token has an unexpected header");

    const key = await signingKey(parsedHeader.data.kid);
    const valid = verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${payload}`),
      key,
      Buffer.from(signature, "base64url"),
    );
    if (!valid) throw new EntraRejected("The ID token's signature is invalid");

    const parsed = claimsSchema.safeParse(decodeJson(payload));
    if (!parsed.success) throw new EntraRejected("The ID token lacks required claims");
    const claims = parsed.data;
    const { issuer } = await discover();
    const seconds = now() / 1000;

    if (claims.iss !== issuer) throw new EntraRejected("The ID token has another issuer");
    if (claims.aud !== settings.clientId)
      throw new EntraRejected("The ID token is for another app");
    if (claims.exp + CLOCK_SKEW_SECONDS < seconds)
      throw new EntraRejected("The ID token has expired");
    if (claims.nbf !== undefined && claims.nbf - CLOCK_SKEW_SECONDS > seconds) {
      throw new EntraRejected("The ID token is not valid yet");
    }
    if (expectedNonce !== undefined && claims.nonce !== expectedNonce) {
      throw new EntraRejected("The ID token belongs to another sign-in");
    }
    return claims;
  }

  /** Which configured groups the User is in, asking Graph when the token can't say (overage). */
  async function groupsOf(claims: Claims, accessToken: string): Promise<string[]> {
    const overage = claims._claim_names?.groups !== undefined || claims.hasgroups === true;
    let memberOf: readonly string[];
    if (claims.groups !== undefined && !overage) {
      memberOf = claims.groups;
    } else if (overage) {
      const res = await call(`${graphUrl}/me/checkMemberGroups`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ groupIds: settings.groupIds }),
      });
      if (!res.ok) throw new EntraUnavailable(`Graph answered ${String(res.status)}`);
      const parsed = graphGroupsSchema.safeParse(await res.json().catch(() => undefined));
      if (!parsed.success) throw new EntraUnavailable("Graph's answer was not understood");
      memberOf = parsed.data.value;
    } else {
      memberOf = [];
    }
    const lowerCase = new Set(memberOf.map((id) => id.toLowerCase()));
    return settings.groupIds.filter((id) => lowerCase.has(id.toLowerCase()));
  }

  async function identityOf(claims: Claims, accessToken: string): Promise<EntraIdentity> {
    const email =
      emailSchema.safeParse(claims.email).data ??
      emailSchema.safeParse(claims.preferred_username).data;
    if (email === undefined) throw new EntraRejected("The ID token has no usable email address");
    const name = claims.name?.trim().slice(0, 200);
    return {
      entraObjectId: claims.oid,
      displayName: name === undefined || name === "" ? email : name,
      email,
      groupIds: await groupsOf(claims, accessToken),
    };
  }

  /**
   * Calls the token endpoint. Entra's own error codes are kept, never its descriptions, which
   * may echo request details.
   */
  async function redeem(
    grant: Record<string, string>,
  ): Promise<
    | { ok: true; token: z.infer<typeof tokenSchema> }
    | { ok: false; error: string; codes: readonly number[] }
  > {
    const { token_endpoint } = await discover();
    const res = await call(token_endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        ...grant,
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        scope: SCOPE,
      }).toString(),
    });
    const body: unknown = await res.json().catch(() => undefined);
    if (res.ok) {
      const parsed = tokenSchema.safeParse(body);
      if (!parsed.success) throw new EntraUnavailable("Entra's token answer was not understood");
      return { ok: true, token: parsed.data };
    }
    if (res.status >= 500) throw new EntraUnavailable(`Entra answered ${String(res.status)}`);
    const refusal = tokenErrorSchema.safeParse(body).data;
    return {
      ok: false,
      error: refusal?.error ?? "unknown_error",
      codes: refusal?.error_codes ?? [],
    };
  }

  /** Errors that mean "this User or session is refused", not "the CRM is misconfigured". */
  const REFUSALS = new Set([
    "invalid_grant",
    "interaction_required",
    "consent_required",
    "login_required",
  ]);

  return {
    async beginSignIn() {
      const { authorization_endpoint } = await discover();
      const pending: PendingSignIn = {
        state: randomToken(),
        nonce: randomToken(),
        codeVerifier: randomToken(),
      };
      const url = new URL(authorization_endpoint);
      url.search = new URLSearchParams({
        client_id: settings.clientId,
        response_type: "code",
        response_mode: "query",
        redirect_uri: settings.redirectUrl,
        scope: SCOPE,
        state: pending.state,
        nonce: pending.nonce,
        code_challenge: createHash("sha256").update(pending.codeVerifier).digest("base64url"),
        code_challenge_method: "S256",
      }).toString();
      return { url: url.toString(), pending };
    },

    async completeSignIn(code, pending) {
      const result = await redeem({
        grant_type: "authorization_code",
        code,
        code_verifier: pending.codeVerifier,
        redirect_uri: settings.redirectUrl,
      });
      if (!result.ok) {
        if (REFUSALS.has(result.error))
          throw new EntraRejected(`Entra refused the code (${result.error})`);
        throw new EntraUnavailable(`Entra refused the CRM (${result.error})`);
      }
      const claims = await verifyIdToken(result.token.id_token, pending.nonce);
      return {
        identity: await identityOf(claims, result.token.access_token),
        refreshToken: result.token.refresh_token,
      };
    },

    async recheck(refreshToken): Promise<RecheckResult> {
      const result = await redeem({ grant_type: "refresh_token", refresh_token: refreshToken });
      if (!result.ok) {
        if (REFUSALS.has(result.error)) {
          const lost = result.codes.some((code) => LOST_ACCESS_CODES.has(code));
          return { access: lost ? "lost" : "sign-in-again" };
        }
        // A misconfiguration must not sign everyone out: treat it like an outage.
        throw new EntraUnavailable(`Entra refused the CRM (${result.error})`);
      }
      // Refreshed ID tokens carry no nonce.
      const claims = await verifyIdToken(result.token.id_token, undefined);
      return {
        access: "granted",
        identity: await identityOf(claims, result.token.access_token),
        refreshToken: result.token.refresh_token,
      };
    },
  };
}
