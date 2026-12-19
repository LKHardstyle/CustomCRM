import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type { Writable } from "node:stream";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import type { EntraSignIn } from "../auth/entra.ts";
import { registerGuard } from "../auth/guard.ts";
import { authRoutes } from "../auth/routes.ts";
import { createSessions } from "../auth/sessions.ts";
import { catalogueRoutes } from "../catalogue/routes.ts";
import { companiesOwnedBy } from "../contacts/owners.ts";
import { contactsRoutes } from "../contacts/routes.ts";
import type { Env } from "../config/env.ts";
import type { Db } from "../db/database.ts";
import { contractsRoutes } from "../contracts/routes.ts";
import { dealsRoutes } from "../deals/routes.ts";
import { followUpsRoutes } from "../follow-ups/routes.ts";
import { interactionsRoutes } from "../interactions/routes.ts";
import { searchRoutes } from "../search/routes.ts";
import { rateLimited } from "./errors.ts";
import { healthRoutes } from "./health.ts";
import { registerProblemHandlers } from "./problem.ts";

export interface AppDeps {
  env: Pick<Env, "LOG_LEVEL" | "NODE_ENV" | "DEV_SIGN_IN">;
  db: Db;
  /** Sign-in through Entra ID. Without it, only the development sign-in (if on) exists. */
  entra?: EntraSignIn | undefined;
  /**
   * The one currency the whole CRM uses (ISO 4217, `CURRENCY`): prices are integers in its minor
   * unit. EUR unless configured.
   */
  currency?: string;
  /** The current time; tests move it. */
  clock?: () => Date;
  /** Where logs go (standard output by default); tests read them. */
  logStream?: Writable;
}

declare module "fastify" {
  interface FastifyContextConfig {
    /** The route's query carries secrets (such as an authorization code): never log it. */
    secretQuery?: boolean;
  }
}

/** The request's URL as logged: without its query on routes whose query is secret. */
function loggedUrl(request: FastifyRequest): string {
  const { url } = request;
  const query = url.indexOf("?");
  if (query === -1 || request.routeOptions.config.secretQuery !== true) return url;
  return `${url.slice(0, query)}?[redacted]`;
}

export async function buildApp({
  env,
  db,
  entra,
  currency = "EUR",
  clock = () => new Date(),
  logStream,
}: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      // Never log credentials or session tokens.
      redact: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
      serializers: {
        req: (request: FastifyRequest) => ({
          method: request.method,
          url: loggedUrl(request),
          host: request.host,
          remoteAddress: request.ip,
        }),
      },
      ...(logStream === undefined ? {} : { stream: logStream }),
    },
    // Behind a reverse proxy in production; trust only its forwarded headers.
    trustProxy: env.NODE_ENV === "production",
    bodyLimit: 1_048_576,
    requestTimeout: 30_000,
    genReqId: () => crypto.randomUUID(),
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerProblemHandlers(app, { production: env.NODE_ENV === "production" });

  await app.register(helmet, {
    // The API serves JSON only, so nothing may load or embed anything.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
  });
  await app.register(rateLimit, {
    max: 300,
    timeWindow: "1 minute",
    errorResponseBuilder: () => rateLimited(),
    // Applied below as an app-wide hook instead, so it runs before the guard.
    global: false,
  });
  // Every request counts, whatever the guard answers. Routes that set `rateLimit: false`
  // (the health checks) are never limited.
  const limit = app.rateLimit();
  app.addHook("onRequest", async (request, reply) => {
    if (request.routeOptions.config.rateLimit === false) return;
    await limit.call(app, request, reply);
  });
  await app.register(cookie);
  const sessions = createSessions({ db, clock, entra });
  registerGuard(app, sessions);

  await app.register(healthRoutes(db), { prefix: "/api" });
  await app.register(
    authRoutes(sessions, {
      secureCookies: env.NODE_ENV === "production",
      // Checked again here, not only at startup, so no wiring mistake can expose it in production.
      devSignIn: env.DEV_SIGN_IN && env.NODE_ENV !== "production",
      entra,
      clock,
      ownedCompanyIds: (userId) => companiesOwnedBy(db, userId),
    }),
    { prefix: "/api" },
  );
  await app.register(contactsRoutes(db), { prefix: "/api" });
  await app.register(interactionsRoutes(db, clock), { prefix: "/api" });
  await app.register(followUpsRoutes(db, clock), { prefix: "/api" });
  await app.register(catalogueRoutes(db, currency, clock), { prefix: "/api" });
  await app.register(dealsRoutes(db, currency, clock), { prefix: "/api" });
  await app.register(contractsRoutes(db, currency, clock), { prefix: "/api" });
  await app.register(searchRoutes(db), { prefix: "/api" });

  return app;
}
