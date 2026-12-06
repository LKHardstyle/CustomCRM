import {
  devSignInSchema,
  problemSchema,
  safeReturnPath,
  sessionStatusSchema,
  signInQuerySchema,
} from "@customcrm/shared";
import type { CookieSerializeOptions } from "@fastify/cookie";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Db } from "../db/database.ts";
import { HttpProblem } from "../http/errors.ts";
import { SESSION_COOKIE, signedInUser } from "./guard.ts";
import { endSession, recordSignIn, startSession } from "./sessions.ts";

export interface AuthOptions {
  /** Send the session cookie only over HTTPS (production). */
  secureCookies: boolean;
  /** Offer the development sign-in. Never true in production. */
  devSignIn: boolean;
}

const errors = { 400: problemSchema, 401: problemSchema, 403: problemSchema };

export function authRoutes(db: Db, options: AuthOptions): FastifyPluginCallbackZod {
  const cookieOptions: CookieSerializeOptions = {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: options.secureCookies,
  };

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
        if (!options.devSignIn) {
          throw new HttpProblem(503, "Service Unavailable", "Sign-in is not available yet.");
        }
        return reply.redirect(`/dev-sign-in?${new URLSearchParams({ returnTo }).toString()}`);
      },
    );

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
          const sessionId = await startSession(db, user.id);
          return reply.setCookie(SESSION_COOKIE, sessionId, cookieOptions).send({ user });
        },
      );
    }

    /** "Who am I": the signed-in User. */
    app.get(
      "/auth/me",
      {
        config: { access: "member" },
        schema: { response: { 200: sessionStatusSchema, ...errors } },
      },
      (request) => ({ user: signedInUser(request) }),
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
