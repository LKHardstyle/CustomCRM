import {
  archivedDealPageSchema,
  archivedDealQuerySchema,
  dealArchiveSchema,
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
import { z } from "zod";
import { actor, adminPowers, member, userId } from "../auth/route-access.ts";
import type { Db } from "../db/database.ts";
import { serverToday } from "../today.ts";
import * as repo from "./repository.ts";

/**
 * Deals: any User opens, reads and edits them; the Company's Owners and Admins win, lose, archive
 * and restore them.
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
      (request) => repo.getDeal(db, request.params.id, actor(request), currency),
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
      (request) => repo.dealHistory(db, request.params.id, request.query, actor(request), currency),
    );

    // Admins, and the Owners of its Company; any other Member gets 403, its Users included.
    app.post(
      "/deals/:id/archive",
      {
        config: adminPowers("not-found", "stale-version"),
        schema: { params: idParamsSchema, body: dealArchiveSchema, response: { 204: z.null() } },
      },
      async (request, reply) => {
        await repo.archiveDeal(
          db,
          request.params.id,
          request.body,
          actor(request),
          serverToday(clock()),
        );
        return reply.code(204).send(null);
      },
    );

    // Refused (409 company-archived) while its Company is archived: restore the Company instead.
    app.post(
      "/deals/:id/restore",
      {
        config: adminPowers("not-found", "stale-version", "company-archived"),
        schema: { params: idParamsSchema, body: dealArchiveSchema, response: { 200: dealSchema } },
      },
      (request) =>
        repo.restoreDeal(
          db,
          request.params.id,
          request.body,
          actor(request),
          currency,
          serverToday(clock()),
        ),
    );

    // The Archived view: archived Deals, most recently archived first, of the Companies the User
    // has an Admin's powers at.
    app.get(
      "/archived/deals",
      {
        config: member(),
        schema: {
          querystring: archivedDealQuerySchema,
          response: { 200: archivedDealPageSchema },
        },
      },
      (request) => repo.listArchivedDeals(db, request.query, actor(request), currency),
    );

    done();
  };
}
