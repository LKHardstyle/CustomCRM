import {
  historyPageSchema,
  historyQuerySchema,
  idParamsSchema,
  interactionCreateSchema,
  interactionPageSchema,
  interactionQuerySchema,
  interactionSchema,
  interactionUpdateSchema,
  unansweredQuerySchema,
  userChoiceListSchema,
  userChoiceQuerySchema,
  type ProblemName,
} from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { signedInSession } from "../auth/guard.ts";
import type { Db } from "../db/database.ts";
import * as repo from "./repository.ts";

/**
 * Route config: who may call a route, and the problems it answers with besides the guard's.
 * Every User logs and reads Interactions.
 */
const member = (...problems: ProblemName[]) => ({ access: "member" as const, problems });

/**
 * @param clock The server's clock: an Interaction can't have happened after its `now`.
 */
export function interactionsRoutes(db: Db, clock: () => Date): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.post(
      "/companies/:id/interactions",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          body: interactionCreateSchema,
          response: { 201: interactionSchema },
        },
      },
      async (request, reply) =>
        reply
          .code(201)
          .send(
            await repo.logInteraction(
              db,
              request.params.id,
              request.body,
              signedInSession(request).user.id,
              clock(),
            ),
          ),
    );

    app.get(
      "/companies/:id/interactions",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: interactionQuerySchema,
          response: { 200: interactionPageSchema },
        },
      },
      (request) => repo.companyInteractions(db, request.params.id, request.query),
    );

    app.get(
      "/contact-persons/:id/interactions",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: interactionQuerySchema,
          response: { 200: interactionPageSchema },
        },
      },
      (request) => repo.contactPersonInteractions(db, request.params.id, request.query),
    );

    // Everyone's, or with `userId` those that User took part in. Fastify matches this static
    // path before `/interactions/:id`.
    app.get(
      "/interactions/unanswered",
      {
        config: member("not-found"),
        schema: { querystring: unansweredQuerySchema, response: { 200: interactionPageSchema } },
      },
      (request) => repo.unansweredInteractions(db, request.query),
    );

    app.get(
      "/interactions/:id",
      {
        config: member("not-found"),
        schema: { params: idParamsSchema, response: { 200: interactionSchema } },
      },
      (request) => repo.getInteraction(db, request.params.id),
    );

    // Any User may call it; only those who took part may edit (403 otherwise).
    app.patch(
      "/interactions/:id",
      {
        config: member("not-found", "not-a-participant", "stale-version"),
        schema: {
          params: idParamsSchema,
          body: interactionUpdateSchema,
          response: { 200: interactionSchema },
        },
      },
      (request) =>
        repo.updateInteraction(
          db,
          request.params.id,
          request.body,
          signedInSession(request).user.id,
          clock(),
        ),
    );

    app.get(
      "/interactions/:id/history",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: historyQuerySchema,
          response: { 200: historyPageSchema },
        },
      },
      (request) => repo.interactionHistory(db, request.params.id, request.query),
    );

    // The Users to choose from: who took part in an Interaction, or whose Interactions to list.
    app.get(
      "/users",
      {
        config: member(),
        schema: { querystring: userChoiceQuerySchema, response: { 200: userChoiceListSchema } },
      },
      (request) => repo.listUsers(db, request.query),
    );

    // Any User reads anyone's, a Deactivated User's included.
    app.get(
      "/users/:id/interactions",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: interactionQuerySchema,
          response: { 200: interactionPageSchema },
        },
      },
      (request) => repo.userInteractions(db, request.params.id, request.query),
    );

    done();
  };
}
