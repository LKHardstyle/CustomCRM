import { searchQuerySchema, searchResponseSchema } from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { actor, member } from "../auth/route-access.ts";
import type { Db } from "../db/database.ts";
import * as repo from "./repository.ts";

export function searchRoutes(db: Db): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.get(
      "/search",
      {
        config: member(),
        schema: {
          querystring: searchQuerySchema,
          response: { 200: searchResponseSchema },
        },
      },
      (request) => repo.search(db, request.query, actor(request)),
    );

    done();
  };
}
