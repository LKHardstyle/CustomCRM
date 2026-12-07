import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { EntraRejected, EntraUnavailable, type PendingSignIn } from "../src/auth/entra.ts";
import { createEntraOidcConnection, type EntraOidcConnection } from "../src/auth/entra-oidc.ts";

const TENANT = "11111111-1111-4111-8111-111111111111";
const ISSUER = `https://login.example/${TENANT}/v2.0`;
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;
const CLIENT_ID = "22222222-2222-4222-8222-222222222222";
const CLIENT_SECRET = "client-secret-value";
const REDIRECT_URL = "https://crm.example/api/auth/callback";
const GRAPH_URL = "https://graph.example/v1.0";
const CRM_GROUP = "33333333-3333-4333-8333-333333333333";
const ADMIN_GROUP = "44444444-4444-4444-8444-444444444444";
const OID = "55555555-5555-4555-8555-555555555555";
const NOW = Date.parse("2026-12-07T09:00:00Z");

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

interface Call {
  url: string;
  method: string;
  body: string;
  headers: Headers;
}

/**
 * A stand-in for Entra's endpoints: discovery, keys, token and Microsoft Graph. Tests set what
 * the next token response holds.
 */
class FakeProvider {
  readonly calls: Call[] = [];
  private readonly key: { privateKey: KeyObject; publicKey: KeyObject };
  private readonly otherKey: { privateKey: KeyObject; publicKey: KeyObject };
  claims: Record<string, unknown> = {};
  /** Overrides the token endpoint's answer. */
  tokenResponse: (() => Response) | undefined;
  signWithUnknownKey = false;
  /** Groups the User is in, as Graph reports them for the groups overage. */
  graphGroups: string[] = [];
  down = false;

  constructor() {
    this.key = generateKeyPairSync("rsa", { modulusLength: 2048 });
    this.otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
  }

  idToken(claims: Record<string, unknown>): string {
    const header = b64url({ alg: "RS256", kid: "key-1", typ: "JWT" });
    const payload = b64url(claims);
    const key = this.signWithUnknownKey ? this.otherKey.privateKey : this.key.privateKey;
    const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), key);
    return `${header}.${payload}.${signature.toString("base64url")}`;
  }

  baseClaims(nonce: string | undefined): Record<string, unknown> {
    return {
      iss: ISSUER,
      aud: CLIENT_ID,
      iat: NOW / 1000 - 10,
      nbf: NOW / 1000 - 10,
      exp: NOW / 1000 + 3600,
      ...(nonce === undefined ? {} : { nonce }),
      oid: OID,
      tid: TENANT,
      name: "Grace Hopper",
      email: "Grace@Example.com",
      groups: [CRM_GROUP],
      ...this.claims,
    };
  }

  fetch = (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    // The connection sends JSON and form bodies as strings.
    const body = typeof init.body === "string" ? init.body : "";
    this.calls.push({
      url,
      method: init.method ?? "GET",
      body,
      headers: new Headers(init.headers),
    });
    if (this.down) return Promise.reject(new TypeError("fetch failed"));

    if (url === DISCOVERY_URL) {
      return Promise.resolve(
        Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/keys`,
        }),
      );
    }
    if (url === `${ISSUER}/keys`) {
      return Promise.resolve(
        Response.json({
          keys: [{ ...this.key.publicKey.export({ format: "jwk" }), kid: "key-1" }],
        }),
      );
    }
    if (url === `${ISSUER}/token`) {
      if (this.tokenResponse !== undefined) return Promise.resolve(this.tokenResponse());
      const form = new URLSearchParams(body);
      const pending = this.pending.get(form.get("code") ?? "");
      return Promise.resolve(
        Response.json({
          token_type: "Bearer",
          access_token: "graph-access-token",
          refresh_token: `refresh-${String(this.calls.length)}`,
          id_token: this.idToken(this.baseClaims(pending?.nonce)),
        }),
      );
    }
    if (url === `${GRAPH_URL}/me/checkMemberGroups`) {
      const asked = (JSON.parse(body) as { groupIds: string[] }).groupIds;
      return Promise.resolve(
        Response.json({ value: asked.filter((id) => this.graphGroups.includes(id)) }),
      );
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  };

  /** Pending sign-ins by the code issued for them, so the token carries the right nonce. */
  readonly pending = new Map<string, PendingSignIn>();
}

describe("Entra connection over OIDC", () => {
  let provider: FakeProvider;
  let entra: EntraOidcConnection;

  beforeEach(() => {
    provider = new FakeProvider();
    entra = createEntraOidcConnection({
      discoveryUrl: DISCOVERY_URL,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      redirectUrl: REDIRECT_URL,
      groupIds: [CRM_GROUP, ADMIN_GROUP],
      graphUrl: GRAPH_URL,
      fetch: provider.fetch,
      now: () => NOW,
    });
  });

  async function signIn(): Promise<Awaited<ReturnType<EntraOidcConnection["completeSignIn"]>>> {
    const { pending } = await entra.beginSignIn();
    provider.pending.set("the-code", pending);
    return entra.completeSignIn("the-code", pending);
  }

  describe("beginning sign-in", () => {
    it("sends the User to Entra's authorization endpoint with state, nonce and PKCE (S256)", async () => {
      const { url, pending } = await entra.beginSignIn();
      const authorize = new URL(url);
      expect(`${authorize.origin}${authorize.pathname}`).toBe(`${ISSUER}/authorize`);
      const params = Object.fromEntries(authorize.searchParams);
      expect(params).toMatchObject({
        client_id: CLIENT_ID,
        response_type: "code",
        response_mode: "query",
        redirect_uri: REDIRECT_URL,
        state: pending.state,
        nonce: pending.nonce,
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(pending.codeVerifier).digest("base64url"),
      });
      expect(params["scope"]?.split(" ")).toEqual(
        expect.arrayContaining(["openid", "profile", "email", "offline_access"]),
      );
    });

    it("never repeats state, nonce or verifier", async () => {
      const a = (await entra.beginSignIn()).pending;
      const b = (await entra.beginSignIn()).pending;
      expect(
        new Set([a.state, a.nonce, a.codeVerifier, b.state, b.nonce, b.codeVerifier]).size,
      ).toBe(6);
      expect(a.codeVerifier.length).toBeGreaterThanOrEqual(43);
    });

    it("reports Entra as unavailable when discovery fails, and tries again next time", async () => {
      provider.down = true;
      await expect(entra.beginSignIn()).rejects.toBeInstanceOf(EntraUnavailable);
      provider.down = false;
      await expect(entra.beginSignIn()).resolves.toBeDefined();
    });
  });

  describe("completing sign-in", () => {
    it("redeems the code with the PKCE verifier and client secret, and returns who signed in", async () => {
      const { pending } = await entra.beginSignIn();
      provider.pending.set("the-code", pending);
      const result = await entra.completeSignIn("the-code", pending);

      expect(result.identity).toEqual({
        entraObjectId: OID,
        displayName: "Grace Hopper",
        email: "grace@example.com",
        groupIds: [CRM_GROUP],
      });
      expect(result.refreshToken).toMatch(/^refresh-/);
      const token = provider.calls.find((c) => c.url === `${ISSUER}/token`);
      expect(token?.method).toBe("POST");
      expect(Object.fromEntries(new URLSearchParams(token?.body))).toMatchObject({
        grant_type: "authorization_code",
        code: "the-code",
        code_verifier: pending.codeVerifier,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: REDIRECT_URL,
      });
    });

    it("reports only the configured groups", async () => {
      provider.claims = { groups: ["other-group", ADMIN_GROUP, CRM_GROUP] };
      expect((await signIn()).identity.groupIds).toEqual([CRM_GROUP, ADMIN_GROUP]);
    });

    it("resolves the two groups through Graph when the User has too many groups for the token", async () => {
      provider.claims = {
        groups: undefined,
        _claim_names: { groups: "src1" },
        _claim_sources: { src1: { endpoint: "https://graph.windows.net/x/getMemberObjects" } },
      };
      provider.graphGroups = [ADMIN_GROUP, CRM_GROUP, "other-group"];

      expect((await signIn()).identity.groupIds).toEqual([CRM_GROUP, ADMIN_GROUP]);
      const graph = provider.calls.find((c) => c.url.startsWith(GRAPH_URL));
      expect(graph?.headers.get("authorization")).toBe("Bearer graph-access-token");
      expect(JSON.parse(graph?.body ?? "{}")).toEqual({ groupIds: [CRM_GROUP, ADMIN_GROUP] });
    });

    it("also resolves them when the token only says the User has groups", async () => {
      provider.claims = { groups: undefined, hasgroups: true };
      provider.graphGroups = [CRM_GROUP];
      expect((await signIn()).identity.groupIds).toEqual([CRM_GROUP]);
    });

    it("treats a token without groups as no groups, without asking Graph", async () => {
      provider.claims = { groups: undefined };
      expect((await signIn()).identity.groupIds).toEqual([]);
      expect(provider.calls.some((c) => c.url.startsWith(GRAPH_URL))).toBe(false);
    });

    it("uses the sign-in name when the token has no email", async () => {
      provider.claims = { email: undefined, preferred_username: "Grace@Example.com" };
      expect((await signIn()).identity.email).toBe("grace@example.com");
    });

    it.each([
      ["a different nonce", { nonce: "replayed" }],
      ["another audience", { aud: "someone-else" }],
      ["another issuer", { iss: "https://login.example/other-tenant/v2.0" }],
      ["an expired token", { exp: NOW / 1000 - 600 }],
      ["a token not valid yet", { nbf: NOW / 1000 + 600 }],
      ["no object ID", { oid: undefined }],
      ["no usable email", { email: undefined, preferred_username: "not-an-email" }],
    ])("rejects %s", async (_, claims) => {
      provider.claims = claims;
      await expect(signIn()).rejects.toBeInstanceOf(EntraRejected);
    });

    it("rejects a token signed with an unknown key", async () => {
      provider.signWithUnknownKey = true;
      await expect(signIn()).rejects.toBeInstanceOf(EntraRejected);
    });

    it("rejects a token whose payload was altered", async () => {
      const real = provider.idToken.bind(provider);
      provider.idToken = (claims) => {
        const [header, , signature] = real(claims).split(".");
        return `${header ?? ""}.${b64url({ ...claims, oid: "attacker" })}.${signature ?? ""}`;
      };
      await expect(signIn()).rejects.toBeInstanceOf(EntraRejected);
    });

    it("rejects a code Entra won't redeem", async () => {
      provider.tokenResponse = () =>
        Response.json({ error: "invalid_grant", error_description: "AADSTS..." }, { status: 400 });
      await expect(signIn()).rejects.toBeInstanceOf(EntraRejected);
    });

    it("reports Entra as unavailable when it fails or can't be reached", async () => {
      provider.tokenResponse = () => new Response("oops", { status: 503 });
      await expect(signIn()).rejects.toBeInstanceOf(EntraUnavailable);

      provider.tokenResponse = undefined;
      const { pending } = await entra.beginSignIn();
      provider.down = true;
      await expect(entra.completeSignIn("the-code", pending)).rejects.toBeInstanceOf(
        EntraUnavailable,
      );
    });

    it("never puts tokens or secrets in its errors", async () => {
      provider.claims = { aud: "someone-else" };
      const error = await signIn().catch((e: unknown) => e);
      expect(String(error)).not.toContain("refresh-");
      expect(String(error)).not.toContain(CLIENT_SECRET);
      expect(String(error)).not.toContain("eyJ");
    });
  });

  describe("recheck", () => {
    it("redeems the refresh token and returns current identity, groups and a new refresh token", async () => {
      provider.claims = { name: "Grace B. Hopper", groups: [CRM_GROUP, ADMIN_GROUP] };
      const result = await entra.recheck("old-refresh-token");
      if (result.access !== "granted") throw new Error("Expected access to be granted");
      expect(result.identity).toEqual({
        entraObjectId: OID,
        displayName: "Grace B. Hopper",
        email: "grace@example.com",
        groupIds: [CRM_GROUP, ADMIN_GROUP],
      });
      expect(result.refreshToken).toMatch(/^refresh-/);
      const token = provider.calls.find((c) => c.url === `${ISSUER}/token`);
      expect(Object.fromEntries(new URLSearchParams(token?.body))).toMatchObject({
        grant_type: "refresh_token",
        refresh_token: "old-refresh-token",
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
      });
    });

    it.each([
      ["disabled", 50057],
      ["deleted", 50034],
      ["no longer assigned to the app", 50105],
    ])("reports lost access when Entra says the User is %s", async (_, code) => {
      provider.tokenResponse = () =>
        Response.json({ error: "invalid_grant", error_codes: [code] }, { status: 400 });
      expect(await entra.recheck("old-refresh-token")).toEqual({ access: "lost" });
    });

    it.each<[string, Record<string, unknown>]>([
      ["after a password change", { error: "invalid_grant", error_codes: [50173] }],
      ["after a sign-in frequency policy", { error: "invalid_grant", error_codes: [70043] }],
      ["when MFA is now required", { error: "interaction_required", error_codes: [50076] }],
      ["when Entra gives no error code", { error: "login_required" }],
      ["when the error codes are not numbers", { error: "invalid_grant", error_codes: "50057" }],
    ])("asks the User to sign in again %s", async (_, answer) => {
      provider.tokenResponse = () => Response.json(answer, { status: 400 });
      expect(await entra.recheck("old-refresh-token")).toEqual({ access: "sign-in-again" });
    });

    it("reports Entra as unavailable on an outage or a misconfiguration, never ending the session", async () => {
      provider.tokenResponse = () => new Response("oops", { status: 500 });
      await expect(entra.recheck("t")).rejects.toBeInstanceOf(EntraUnavailable);
      provider.tokenResponse = () => Response.json({ error: "invalid_client" }, { status: 401 });
      await expect(entra.recheck("t")).rejects.toBeInstanceOf(EntraUnavailable);
    });
  });
});
