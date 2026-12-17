import {
  dealCreateSchema,
  dealPageSchema,
  dealQuerySchema,
  dealSchema,
  dealUpdateSchema,
  historyPageSchema,
  historyQuerySchema,
  idParamsSchema,
} from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { member, userId } from "../auth/route-access.ts";
import type { Db } from "../db/database.ts";
import { serverToday } from "../today.ts";
import * as repo from "./repository.ts";

/**
 * Deals: any User opens, reads and edits them.
 *
 * @param currency The one currency the CRM uses (ISO 4217); every amount is in its minor unit.
 * @param clock The server's clock, whose today decides which Contracts are running.
 */
export function dealsRoutes(db: Db, currency: string, clock: () => Date): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.post(
      "/companies/:id/deals",
      {
        config: member("not-found"),
        schema: { params: idParamsSchema, body: dealCreateSchema, response: { 201: dealSchema } },
      },
      async (request, reply) =>
        reply
          .code(201)
          .send(
            await repo.openDeal(
              db,
              request.params.id,
              request.body,
              userId(request),
              currency,
              serverToday(clock()),
            ),
          ),
    );

    app.get(
      "/companies/:id/deals",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: dealQuerySchema,
          response: { 200: dealPageSchema },
        },
      },
      (request) => repo.companyDeals(db, request.params.id, request.query, currency),
    );

    app.get(
      "/deals/:id",
      {
        config: member("not-found"),
        schema: { params: idParamsSchema, response: { 200: dealSchema } },
      },
      (request) => repo.getDeal(db, request.params.id, currency),
    );

    app.patch(
      "/deals/:id",
      {
        config: member("not-found", "stale-version"),
        schema: { params: idParamsSchema, body: dealUpdateSchema, response: { 200: dealSchema } },
      },
      (request) => repo.updateDeal(db, request.params.id, request.body, userId(request), currency),
    );

    app.get(
      "/deals/:id/history",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: historyQuerySchema,
          response: { 200: historyPageSchema },
        },
      },
      (request) => repo.dealHistory(db, request.params.id, request.query, currency),
    );

    done();
  };
}
