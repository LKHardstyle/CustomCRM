import {
  dealCreateSchema,
  dealLoseSchema,
  dealPageSchema,
  dealPipelineQuerySchema,
  dealPipelineSchema,
  dealQuerySchema,
  dealSchema,
  dealUpdateSchema,
  dealWinSchema,
  historyPageSchema,
  historyQuerySchema,
  idParamsSchema,
} from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { actor, member, userId } from "../auth/route-access.ts";
import type { Db } from "../db/database.ts";
import { serverToday } from "../today.ts";
import * as repo from "./repository.ts";

/**
 * Deals: any User opens, reads and edits them; the Company's Owners and Admins win and lose them.
 *
 * @param currency The one currency the CRM uses (ISO 4217); every amount is in its minor unit.
 * @param clock The server's clock: when a Deal was won or lost, and the today that decides which
 *   Contracts are running.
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
      "/deals",
      {
        config: member(),
        schema: { querystring: dealPipelineQuerySchema, response: { 200: dealPipelineSchema } },
      },
      (request) => repo.dealPipeline(db, request.query, currency),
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
        config: member("not-found", "deal-decided", "stale-version"),
        schema: { params: idParamsSchema, body: dealUpdateSchema, response: { 200: dealSchema } },
      },
      (request) => repo.updateDeal(db, request.params.id, request.body, userId(request), currency),
    );

    app.post(
      "/deals/:id/win",
      {
        config: member("not-found", "cannot-decide-deal", "deal-decided", "stale-version"),
        schema: { params: idParamsSchema, body: dealWinSchema, response: { 200: dealSchema } },
      },
      (request) =>
        repo.winDeal(db, request.params.id, request.body, actor(request), clock(), currency),
    );

    app.post(
      "/deals/:id/lose",
      {
        config: member("not-found", "cannot-decide-deal", "deal-decided", "stale-version"),
        schema: { params: idParamsSchema, body: dealLoseSchema, response: { 200: dealSchema } },
      },
      (request) =>
        repo.loseDeal(
          db,
          request.params.id,
          request.body.version,
          actor(request),
          clock(),
          currency,
        ),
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
