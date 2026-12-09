import {
  activeUserListSchema,
  idParamsSchema,
  interactionCreateSchema,
  interactionPageSchema,
  interactionQuerySchema,
  interactionSchema,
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

    // The Users who can take part in an Interaction.
    app.get(
      "/users",
      { config: member(), schema: { response: { 200: activeUserListSchema } } },
      () => repo.listActiveUsers(db),
    );

    done();
  };
}
