import {
  devSignInSchema,
  meSchema,
  safeReturnPath,
  sessionStatusSchema,
  signInQuerySchema,
} from "@customcrm/shared";
import type { CookieSerializeOptions } from "@fastify/cookie";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { signInUnavailable } from "../http/errors.ts";
import { EntraUnavailable, type EntraSignIn } from "./entra.ts";
import { SESSION_COOKIE, signedInSession } from "./guard.ts";
import { createSecretBox } from "./secret-box.ts";
import type { Sessions } from "./sessions.ts";

export interface AuthOptions {
  /** Send cookies only over HTTPS (production). */
  secureCookies: boolean;
  /** Offer the development sign-in. Never true in production. */
  devSignIn: boolean;
  /** Real sign-in. When set, it is where sign-in goes. */
  entra: EntraSignIn | undefined;
  clock: () => Date;
  /** The Companies a User owns, active or archived, for "who am I". */
  ownedCompanyIds: (userId: string) => Promise<string[]>;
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

export function authRoutes(sessions: Sessions, options: AuthOptions): FastifyPluginCallbackZod {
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

  return (app, _options, done) => {
    /**
     * Start of sign-in: the web app sends Users here, with the page to come back to.
     * Only paths within the app are kept as the return path.
     */
    app.get(
      "/auth/sign-in",
      {
        config: { access: "public", problems: ["sign-in-unavailable"] },
        schema: { querystring: signInQuerySchema, response: { 302: z.null() } },
      },
      async (request, reply) => {
        const returnTo = safeReturnPath(request.query.returnTo);
        if (entra !== undefined && pendingBox !== undefined) {
          let started;
          try {
            started = await entra.connection.beginSignIn();
          } catch (error) {
            request.log.error({ err: error }, "Sign-in could not start");
            throw signInUnavailable(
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
          throw signInUnavailable("Sign-in is not available yet.");
        }
        return reply.redirect(`/dev-sign-in?${new URLSearchParams({ returnTo }).toString()}`);
      },
    );

    if (entra !== undefined && pendingBox !== undefined) {
      /**
       * Entra sends the browser back here. Whatever goes wrong, the User lands on a page of
       * the web app, never on an error document, and nothing from the request is echoed.
       */
      app.get(
        "/auth/callback",
        {
          // The query holds the authorization code and state.
          config: { access: "public", secretQuery: true },
          schema: { querystring: callbackQuerySchema, response: { 302: z.null() } },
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

          const started = await sessions.startFromEntra(result);
          if (started.status === "no-access") {
            request.log.info("Sign-in refused: not in the CRM group");
            return reply.redirect("/no-access");
          }
          const { user } = started;
          request.log.info({ userId: user.id, role: user.role }, "Signed in");
          return reply
            .setCookie(SESSION_COOKIE, started.sessionId, cookieOptions)
            .redirect(returnTo);
        },
      );
    }

    if (options.devSignIn) {
      /** Development and tests only: sign in as a chosen fake User with a chosen Role. */
      app.post(
        "/auth/dev-sign-in",
        {
          config: { access: "public" },
          schema: { body: devSignInSchema, response: { 200: sessionStatusSchema } },
        },
        async (request, reply) => {
          const { sessionId, ...status } = await sessions.startDevelopment(request.body);
          return reply.setCookie(SESSION_COOKIE, sessionId, cookieOptions).send(status);
        },
      );
    }

    /**
     * "Who am I": the signed-in User, the time left until the idle limit, and the Companies they
     * own. The web app asks this to time its warning, so asking doesn't count as activity.
     */
    app.get(
      "/auth/me",
      {
        config: { access: "member", activity: false },
        schema: { response: { 200: meSchema } },
      },
      async (request) => {
        const session = signedInSession(request);
        return { ...session, ownedCompanyIds: await options.ownedCompanyIds(session.user.id) };
      },
    );

    /** Ends this device's session only. The User's other devices stay signed in. */
    app.post(
      "/auth/sign-out",
      { config: { access: "public" }, schema: { response: { 204: z.null() } } },
      async (request, reply) => {
        const sessionId = request.cookies[SESSION_COOKIE];
        if (sessionId !== undefined) await sessions.end(sessionId);
        return reply.clearCookie(SESSION_COOKIE, cookieOptions).code(204).send(null);
      },
    );

    done();
  };
}
