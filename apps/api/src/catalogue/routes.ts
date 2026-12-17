import { oneTimePeriodSchema, stageListSchema } from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { admin, member } from "../auth/route-access.ts";
import type { Db } from "../db/database.ts";
import * as repo from "./repository.ts";

/** The Catalogue: every User reads it, and only Admins change it. */
export function catalogueRoutes(db: Db): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.get(
      "/stages",
      { config: member(), schema: { response: { 200: stageListSchema } } },
      async () => ({ items: await repo.listStages(db) }),
    );

    app.get(
      "/settings/one-time-period",
      { config: member(), schema: { response: { 200: oneTimePeriodSchema } } },
      () => repo.getOneTimePeriod(db),
    );

    app.put(
      "/settings/one-time-period",
      {
        config: admin(),
        schema: { body: oneTimePeriodSchema, response: { 200: oneTimePeriodSchema } },
      },
      (request) => repo.setOneTimePeriod(db, request.body),
    );

    done();
  };
}
