import { searchDropdownSchema, searchQuerySchema } from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { member } from "../auth/route-access.ts";
import type { Db } from "../db/database.ts";
import * as repo from "./repository.ts";

export function searchRoutes(db: Db): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.get(
      "/search",
      {
        config: member(),
        schema: { querystring: searchQuerySchema, response: { 200: searchDropdownSchema } },
      },
      (request) => repo.searchDropdown(db, request.query),
    );

    done();
  };
}
