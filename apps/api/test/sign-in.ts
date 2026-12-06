import { CSRF_HEADER, CSRF_HEADER_VALUE, type DevSignIn } from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { SESSION_COOKIE } from "../src/auth/guard.ts";

export const ADA: DevSignIn = {
  entraObjectId: "6f1c2c1e-0000-4000-8000-00000000ada1",
  displayName: "Ada Lovelace",
  email: "ada@example.com",
  role: "member",
};

/** The header the web app sends on every request. */
export const CSRF = { [CSRF_HEADER]: CSRF_HEADER_VALUE };

/** Calls the development sign-in as the given fake User. */
export function devSignIn(
  app: FastifyInstance,
  user: Record<string, unknown>,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: "POST",
    url: "/api/auth/dev-sign-in",
    headers: CSRF,
    payload: user,
  });
}

/** Signs in through the development sign-in and returns the session cookie to send. */
export async function signIn(
  app: FastifyInstance,
  user: DevSignIn = ADA,
): Promise<Record<string, string>> {
  const res = await devSignIn(app, user);
  const session = res.cookies.find((c) => c.name === SESSION_COOKIE);
  if (res.statusCode !== 200 || session === undefined) {
    throw new Error(`Development sign-in failed (${String(res.statusCode)})`);
  }
  return { [SESSION_COOKIE]: session.value };
}
