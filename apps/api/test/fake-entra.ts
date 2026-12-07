import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import {
  EntraRejected,
  type EntraConnection,
  type EntraIdentity,
  type EntraSignIn,
  type PendingSignIn,
  type RecheckResult,
} from "../src/auth/entra.ts";

export const CRM_GROUP = "aaaaaaaa-0000-4000-8000-000000000001";
export const ADMIN_GROUP = "aaaaaaaa-0000-4000-8000-000000000002";
export const OTHER_GROUP = "aaaaaaaa-0000-4000-8000-000000000003";

export const GRACE: EntraIdentity = {
  entraObjectId: "6f1c2c1e-0000-4000-8000-0000000grace",
  displayName: "Grace Hopper",
  email: "grace@example.com",
  groupIds: [CRM_GROUP],
};

/** The authorization URL the fake sends Users to. */
export const FAKE_AUTHORIZE_URL = "https://login.example/authorize";

/**
 * A stand-in for Entra, controlled per test: who signs in next, with which groups, and
 * whether completing the sign-in fails. It checks the code and PKCE verifier like Entra does.
 */
export class FakeEntra implements EntraConnection {
  /** Who signs in at the next completed sign-in. */
  next: EntraIdentity = GRACE;
  /** When set, completing the sign-in fails with this error. */
  failWith: Error | undefined;
  /** The refresh tokens handed out, newest last. */
  readonly refreshTokens: string[] = [];
  completedSignIns = 0;
  /**
   * What the next recheck answers: still has access (as `next`), lost access, must sign in
   * again, or an outage.
   */
  recheckAnswer: RecheckResult["access"] | Error = "granted";
  /** The refresh tokens each recheck was asked with, oldest first. */
  readonly rechecked: string[] = [];

  private readonly started = new Map<string, PendingSignIn>();
  private readonly codes = new Map<string, PendingSignIn>();

  beginSignIn(): Promise<{ url: string; pending: PendingSignIn }> {
    const pending: PendingSignIn = {
      state: randomUUID(),
      nonce: randomUUID(),
      codeVerifier: randomUUID(),
    };
    this.started.set(pending.state, pending);
    const url = new URL(FAKE_AUTHORIZE_URL);
    url.searchParams.set("state", pending.state);
    return Promise.resolve({ url: url.toString(), pending });
  }

  /** What Entra does when the User signs in: hand out a code bound to that sign-in. */
  issueCode(state: string): string {
    const pending = this.started.get(state);
    if (pending === undefined) throw new Error("No sign-in was started with this state");
    const code = `code-${randomUUID()}`;
    this.codes.set(code, pending);
    return code;
  }

  completeSignIn(
    code: string,
    pending: PendingSignIn,
  ): Promise<{ identity: EntraIdentity; refreshToken: string }> {
    this.completedSignIns += 1;
    if (this.failWith !== undefined) return Promise.reject(this.failWith);
    const issuedFor = this.codes.get(code);
    this.codes.delete(code);
    if (issuedFor?.codeVerifier !== pending.codeVerifier || issuedFor.nonce !== pending.nonce) {
      return Promise.reject(new EntraRejected("Unknown code or wrong PKCE verifier"));
    }
    const refreshToken = `refresh-token-${randomUUID()}`;
    this.refreshTokens.push(refreshToken);
    return Promise.resolve({ identity: this.next, refreshToken });
  }

  /**
   * Asks the fake whether a session is still good. It answers with `recheckAnswer`; "granted"
   * reports `next` and hands out a new (rotated) refresh token. A refresh token it never handed
   * out is refused like Entra refuses it: sign in again.
   */
  recheck(refreshToken: string): Promise<RecheckResult> {
    this.rechecked.push(refreshToken);
    if (this.recheckAnswer instanceof Error) return Promise.reject(this.recheckAnswer);
    if (this.recheckAnswer !== "granted") return Promise.resolve({ access: this.recheckAnswer });
    if (!this.refreshTokens.includes(refreshToken)) {
      return Promise.resolve({ access: "sign-in-again" });
    }
    const rotated = `refresh-token-${randomUUID()}`;
    this.refreshTokens.push(rotated);
    return Promise.resolve({ access: "granted", identity: this.next, refreshToken: rotated });
  }
}

export const SESSION_SECRET = "test-session-secret-that-is-at-least-32-chars";

export function entraSignInFor(fake: FakeEntra): EntraSignIn {
  return {
    connection: fake,
    crmGroupId: CRM_GROUP,
    adminGroupId: ADMIN_GROUP,
    sessionSecret: SESSION_SECRET,
  };
}

/** A whole sign-in at (fake) Entra as `identity`, without the CRM: what Entra reports back. */
export async function completedSignIn(
  fake: FakeEntra,
  identity: EntraIdentity = GRACE,
): Promise<{ identity: EntraIdentity; refreshToken: string }> {
  fake.next = identity;
  const { pending } = await fake.beginSignIn();
  return fake.completeSignIn(fake.issueCode(pending.state), pending);
}

/** The cookies a response sets, as a cookie jar to send with the next request. */
export function jarOf(res: LightMyRequestResponse): Record<string, string> {
  return Object.fromEntries(res.cookies.map((c) => [c.name, c.value]));
}

/** Starts sign-in in the browser and follows the redirect to (fake) Entra. */
export async function startSignIn(
  app: FastifyInstance,
  returnTo?: string,
): Promise<{ res: LightMyRequestResponse; state: string; jar: Record<string, string> }> {
  const query = returnTo === undefined ? "" : `?${new URLSearchParams({ returnTo }).toString()}`;
  const res = await app.inject({ method: "GET", url: `/api/auth/sign-in${query}` });
  const location = new URL(res.headers.location ?? "");
  return { res, state: location.searchParams.get("state") ?? "", jar: jarOf(res) };
}

/** Entra sends the browser back to the callback with these query parameters. */
export function callback(
  app: FastifyInstance,
  params: Record<string, string>,
  cookies: Record<string, string>,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: "GET",
    url: `/api/auth/callback?${new URLSearchParams(params).toString()}`,
    cookies,
  });
}

/**
 * A whole sign-in through (fake) Entra as `identity`. Returns the callback's response, whose
 * cookies hold the session on success.
 */
export async function entraSignIn(
  app: FastifyInstance,
  fake: FakeEntra,
  identity: EntraIdentity = GRACE,
  returnTo?: string,
): Promise<LightMyRequestResponse> {
  fake.next = identity;
  const started = await startSignIn(app, returnTo);
  const code = fake.issueCode(started.state);
  return callback(app, { code, state: started.state }, started.jar);
}
