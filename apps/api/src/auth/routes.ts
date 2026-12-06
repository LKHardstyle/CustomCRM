import {
  devSignInSchema,
  IDLE_LIMIT_SECONDS,
  problemSchema,
  safeReturnPath,
  sessionStatusSchema,
  signInQuerySchema,
  type Role,
} from "@customcrm/shared";
import type { CookieSerializeOptions } from "@fastify/cookie";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Db } from "../db/database.ts";
import { HttpProblem } from "../http/errors.ts";
import { EntraUnavailable, type EntraConnection } from "./entra.ts";
import { SESSION_COOKIE, signedInUser } from "./guard.ts";
import { createSecretBox } from "./secret-box.ts";
import { deactivateUser, endSession, recordSignIn, startSession } from "./sessions.ts";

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

export interface AuthOptions {
  /** Send cookies only over HTTPS (production). */
  secureCookies: boolean;
  /** Offer the development sign-in. Never true in production. */
  devSignIn: boolean;
  /** Real sign-in. When set, it is where sign-in goes. */
  entra: EntraSignIn | undefined;
  clock: () => Date;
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

/** Binds a sign-in in progress to the browser that started it. */
const SIGN_IN_COOKIE = "crm_sign_in";
const SIGN_IN_SECONDS = 600;

const pendingCookieSchema = z.object({
  state: z.string(),
  nonce: z.string(),
  codeVerifier: z.string(),
  returnTo: z.string(),
  expiresAt: z.number(),
});

/** What Entra sends back. Other parameters (such as session_state) are ignored. */
const callbackQuerySchema = z.looseObject({
  code: z.string().max(8192).optional(),
  state: z.string().max(512).optional(),
  error: z.string().max(256).optional(),
});

const errors = { 400: problemSchema, 401: problemSchema, 403: problemSchema };

/** The sign-in in progress, if the cookie is ours, unaltered and well-formed. */
function readPending(
  box: ReturnType<typeof createSecretBox>,
  sealed: string | undefined,
): z.infer<typeof pendingCookieSchema> | undefined {
  if (sealed === undefined) return undefined;
  const opened = box.open(Buffer.from(sealed, "base64url"));
  if (opened === undefined) return undefined;
  try {
    return pendingCookieSchema.safeParse(JSON.parse(opened)).data;
  } catch {
    return undefined;
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function authRoutes(db: Db, options: AuthOptions): FastifyPluginCallbackZod {
  const cookieOptions: CookieSerializeOptions = {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: options.secureCookies,
  };
  // Lax lets the cookie come along on Entra's top-level redirect back to the callback.
  const signInCookieOptions: CookieSerializeOptions = {
    ...cookieOptions,
    path: "/api/auth",
    maxAge: SIGN_IN_SECONDS,
  };
  const { entra } = options;
  const pendingBox =
    entra === undefined ? undefined : createSecretBox(entra.sessionSecret, "sign-in cookie");
  const refreshTokenBox =
    entra === undefined ? undefined : createSecretBox(entra.sessionSecret, "refresh token");

  return (app, _options, done) => {
    /**
     * Start of sign-in: the web app sends Users here, with the page to come back to.
     * Only paths within the app are kept as the return path.
     */
    app.get(
      "/auth/sign-in",
      {
        config: { access: "public" },
        schema: {
          querystring: signInQuerySchema,
          response: { 302: z.null(), 503: problemSchema, ...errors },
        },
      },
      async (request, reply) => {
        const returnTo = safeReturnPath(request.query.returnTo);
        if (entra !== undefined && pendingBox !== undefined) {
          let started;
          try {
            started = await entra.connection.beginSignIn();
          } catch (error) {
            request.log.error({ err: error }, "Sign-in could not start");
            throw new HttpProblem(
              503,
              "Service Unavailable",
              "Sign-in is not possible right now. Please try again in a few minutes.",
            );
          }
          const cookie = pendingBox.seal(
            JSON.stringify({
              ...started.pending,
              returnTo,
              expiresAt: options.clock().getTime() + SIGN_IN_SECONDS * 1000,
            }),
          );
          return reply
            .setCookie(SIGN_IN_COOKIE, cookie.toString("base64url"), signInCookieOptions)
            .redirect(started.url);
        }
        if (!options.devSignIn) {
          throw new HttpProblem(503, "Service Unavailable", "Sign-in is not available yet.");
        }
        return reply.redirect(`/dev-sign-in?${new URLSearchParams({ returnTo }).toString()}`);
      },
    );

    if (entra !== undefined && pendingBox !== undefined && refreshTokenBox !== undefined) {
      /**
       * Entra sends the browser back here. Whatever goes wrong, the User lands on a page of
       * the web app, never on an error document, and nothing from the request is echoed.
       */
      app.get(
        "/auth/callback",
        {
          config: { access: "public" },
          schema: { querystring: callbackQuerySchema, response: { 302: z.null(), ...errors } },
        },
        async (request, reply) => {
          reply.clearCookie(SIGN_IN_COOKIE, signInCookieOptions);

          const pending = readPending(pendingBox, request.cookies[SIGN_IN_COOKIE]);
          const returnTo = safeReturnPath(pending?.returnTo);

          const fail = (reason: string) => {
            request.log.warn({ reason }, "Sign-in failed");
            return reply.redirect(
              `/sign-in-failed?${new URLSearchParams({ returnTo }).toString()}`,
            );
          };

          if (pending === undefined) return fail("No sign-in was started in this browser");
          if (pending.expiresAt < options.clock().getTime()) return fail("The sign-in expired");
          const { code, state, error } = request.query;
          if (state === undefined || !sameText(state, pending.state)) {
            return fail("The state does not match this browser's sign-in");
          }
          // Only Entra's error code is logged; its description may contain request details.
          if (error !== undefined) return fail(`Entra answered ${error}`);
          if (code === undefined) return fail("Entra sent no code");

          let result;
          try {
            result = await entra.connection.completeSignIn(code, pending);
          } catch (err) {
            const reason =
              err instanceof Error ? `${err.name}: ${err.message}` : "Completing sign-in failed";
            if (err instanceof EntraUnavailable) request.log.error({ reason }, "Entra unavailable");
            return fail(reason);
          }

          const { identity } = result;
          const role = roleFromGroups(identity.groupIds, entra);
          if (role === undefined) {
            await deactivateUser(db, identity.entraObjectId);
            request.log.info("Sign-in refused: not in the CRM group");
            return reply.redirect("/no-access");
          }

          const user = await recordSignIn(db, {
            entraObjectId: identity.entraObjectId,
            displayName: identity.displayName,
            email: identity.email,
            role,
          });
          const sessionId = await startSession(
            db,
            user.id,
            options.clock(),
            refreshTokenBox.seal(result.refreshToken),
          );
          request.log.info({ userId: user.id, role }, "Signed in");
          return reply.setCookie(SESSION_COOKIE, sessionId, cookieOptions).redirect(returnTo);
        },
      );
    }

    if (options.devSignIn) {
      /** Development and tests only: sign in as a chosen fake User with a chosen Role. */
      app.post(
        "/auth/dev-sign-in",
        {
          config: { access: "public" },
          schema: { body: devSignInSchema, response: { 200: sessionStatusSchema, ...errors } },
        },
        async (request, reply) => {
          const user = await recordSignIn(db, request.body);
          const sessionId = await startSession(db, user.id, options.clock());
          return reply
            .setCookie(SESSION_COOKIE, sessionId, cookieOptions)
            .send({ user, idleExpiresInSeconds: IDLE_LIMIT_SECONDS });
        },
      );
    }

    /**
     * "Who am I": the signed-in User and the time left until the idle limit. The web app asks
     * this to time its warning, so asking doesn't count as activity.
     */
    app.get(
      "/auth/me",
      {
        config: { access: "member", activity: false },
        schema: { response: { 200: sessionStatusSchema, ...errors } },
      },
      (request) => {
        const user = signedInUser(request);
        const expiresAt = request.idleExpiresAt?.getTime() ?? 0;
        const left = Math.max(0, expiresAt - options.clock().getTime());
        return { user, idleExpiresInSeconds: Math.floor(left / 1000) };
      },
    );

    /** Ends this device's session only. The User's other devices stay signed in. */
    app.post(
      "/auth/sign-out",
      { config: { access: "public" }, schema: { response: { 204: z.null(), ...errors } } },
      async (request, reply) => {
        const sessionId = request.cookies[SESSION_COOKIE];
        if (sessionId !== undefined) await endSession(db, sessionId);
        return reply.clearCookie(SESSION_COOKIE, cookieOptions).code(204).send(null);
      },
    );

    done();
  };
}
