import { healthSchema } from "@customcrm/shared";
import { sql } from "kysely";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import type { Db } from "../db/database.ts";

export function healthRoutes(db: Db): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    /** Liveness: the process is up. Never touches dependencies. */
    app.get(
      "/health/live",
      {
        schema: { response: { 200: healthSchema } },
        config: { access: "public", rateLimit: false },
      },
      () => ({ status: "ok" as const }),
    );

    /** Readiness: the process can serve traffic (database reachable). */
    app.get(
      "/health/ready",
      {
        schema: { response: { 200: healthSchema, 503: healthSchema } },
        config: { access: "public", rateLimit: false },
      },
      async (request, reply) => {
        try {
          await sql`select 1`.execute(db);
          return { status: "ok" as const };
        } catch (error) {
          request.log.warn({ err: error }, "Readiness check failed");
          return reply.code(503).send({ status: "unavailable" as const });
        }
      },
    );

    done();
  };
}
