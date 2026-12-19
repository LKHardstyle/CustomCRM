import {
  SEARCH_PAGE_LIMIT,
  searchQuerySchema,
  searchResponseSchema,
  type SearchQueryData,
  type SearchResponse,
} from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import type { Actor } from "../auth/actor.ts";
import { actor, member } from "../auth/route-access.ts";
import type { Db } from "../db/database.ts";
import * as repo from "./repository.ts";
import { searchShortcuts } from "./shortcuts.ts";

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
      (request) => search(db, request.query, actor(request)),
    );

    done();
  };
}

/**
 * The dropdown, its shortcuts and its groups, without `type`; the results page with it, with
 * `includeArchived` adding the archived records the reader may see.
 */
async function search(db: Db, query: SearchQueryData, reader: Actor): Promise<SearchResponse> {
  if (query.type === undefined) {
    const [shortcuts, { groups }] = await Promise.all([
      searchShortcuts(db, query.q),
      repo.searchDropdown(db, query.q),
    ]);
    return { shortcuts, groups };
  }
  return repo.searchPage(db, {
    query: query.q,
    type: query.type,
    limit: query.limit ?? SEARCH_PAGE_LIMIT,
    offset: query.offset ?? 0,
    ...(query.includeArchived === true ? { archivedFor: reader } : {}),
  });
}
