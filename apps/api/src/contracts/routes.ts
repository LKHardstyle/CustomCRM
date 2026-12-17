import {
  contractCreateSchema,
  contractEndSchema,
  contractPageSchema,
  contractQuerySchema,
  contractSchema,
  contractUpdateSchema,
  historyPageSchema,
  historyQuerySchema,
  idParamsSchema,
} from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { actor, adminPowers, member } from "../auth/route-access.ts";
import type { Db } from "../db/database.ts";
import { serverToday } from "../today.ts";
import * as repo from "./repository.ts";

/**
 * Contracts: any User reads them; only a Company's current Owners and Admins enter, edit and end them
 * (ADR 0006, ADR 0007).
 *
 * @param currency The one currency the CRM uses (ISO 4217); every amount is in its minor unit.
 * @param clock The server's clock, whose today decides which Contracts are running.
 */
export function contractsRoutes(
  db: Db,
  currency: string,
  clock: () => Date,
): FastifyPluginCallbackZod {
  const today = () => serverToday(clock());
  return (app, _options, done) => {
    app.post(
      "/companies/:id/contracts",
      {
        config: adminPowers("not-found"),
        schema: {
          params: idParamsSchema,
          body: contractCreateSchema,
          response: { 201: contractSchema },
        },
      },
      async (request, reply) =>
        reply
          .code(201)
          .send(
            await repo.enterContract(
              db,
              request.params.id,
              request.body,
              actor(request),
              currency,
              today(),
            ),
          ),
    );

    app.get(
      "/companies/:id/contracts",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: contractQuerySchema,
          response: { 200: contractPageSchema },
        },
      },
      (request) => repo.companyContracts(db, request.params.id, request.query, currency, today()),
    );

    app.get(
      "/contracts/:id",
      {
        config: member("not-found"),
        schema: { params: idParamsSchema, response: { 200: contractSchema } },
      },
      (request) => repo.getContract(db, request.params.id, currency, today()),
    );

    app.patch(
      "/contracts/:id",
      {
        config: adminPowers("not-found", "stale-version", "contract-ended"),
        schema: {
          params: idParamsSchema,
          body: contractUpdateSchema,
          response: { 200: contractSchema },
        },
      },
      (request) =>
        repo.updateContract(db, request.params.id, request.body, actor(request), currency, today()),
    );

    app.post(
      "/contracts/:id/end",
      {
        config: adminPowers("not-found", "stale-version", "contract-ended"),
        schema: {
          params: idParamsSchema,
          body: contractEndSchema,
          response: { 200: contractSchema },
        },
      },
      (request) =>
        repo.endContract(db, request.params.id, request.body, actor(request), currency, today()),
    );

    app.get(
      "/contracts/:id/history",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: historyQuerySchema,
          response: { 200: historyPageSchema },
        },
      },
      (request) => repo.contractHistory(db, request.params.id, request.query, currency, today()),
    );

    done();
  };
}
