import {
  followUpCountQuerySchema,
  followUpCountSchema,
  followUpCreateSchema,
  followUpPageSchema,
  followUpQuerySchema,
  followUpSchema,
  followUpUpdateSchema,
  historyPageSchema,
  historyQuerySchema,
  idParamsSchema,
} from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { actor, member, userId } from "../auth/route-access.ts";
import type { Db } from "../db/database.ts";
import * as repo from "./repository.ts";

/**
 * @param clock The server's clock: a new or changed due date must not be earlier than its UTC
 *   date minus one day.
 */
export function followUpsRoutes(db: Db, clock: () => Date): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.post(
      "/companies/:id/follow-ups",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          body: followUpCreateSchema,
          response: { 201: followUpSchema },
        },
      },
      async (request, reply) =>
        reply
          .code(201)
          .send(
            await repo.planFollowUp(db, request.params.id, request.body, userId(request), clock()),
          ),
    );

    app.get(
      "/companies/:id/follow-ups",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: followUpQuerySchema,
          response: { 200: followUpPageSchema },
        },
      },
      (request) => repo.companyFollowUps(db, request.params.id, request.query),
    );

    app.get(
      "/contact-persons/:id/follow-ups",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: followUpQuerySchema,
          response: { 200: followUpPageSchema },
        },
      },
      (request) => repo.contactPersonFollowUps(db, request.params.id, request.query),
    );

    app.get(
      "/interactions/:id/follow-ups",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: followUpQuerySchema,
          response: { 200: followUpPageSchema },
        },
      },
      (request) => repo.interactionFollowUps(db, request.params.id, request.query),
    );

    // Any User reads anyone's, a Deactivated User's included.
    app.get(
      "/users/:id/follow-ups",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: followUpQuerySchema,
          response: { 200: followUpPageSchema },
        },
      },
      (request) => repo.userFollowUps(db, request.params.id, request.query),
    );

    // The signed-in User's, for the navigation. `today` is the browser's local date. Fastify
    // matches this static path before `/follow-ups/:id`.
    app.get(
      "/follow-ups/count",
      {
        config: member(),
        schema: { querystring: followUpCountQuerySchema, response: { 200: followUpCountSchema } },
      },
      (request) => repo.followUpCount(db, userId(request), request.query.today),
    );

    app.get(
      "/follow-ups/:id",
      {
        config: member("not-found"),
        schema: { params: idParamsSchema, response: { 200: followUpSchema } },
      },
      (request) => repo.getFollowUp(db, request.params.id),
    );

    // Any User may call it; only its Users, its Company's Owners and Admins may edit (403).
    app.patch(
      "/follow-ups/:id",
      {
        config: member("not-found", "cannot-change-follow-up", "stale-version"),
        schema: {
          params: idParamsSchema,
          body: followUpUpdateSchema,
          response: { 200: followUpSchema },
        },
      },
      (request) =>
        repo.updateFollowUp(db, request.params.id, request.body, actor(request), clock()),
    );

    app.get(
      "/follow-ups/:id/history",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: historyQuerySchema,
          response: { 200: historyPageSchema },
        },
      },
      (request) => repo.followUpHistory(db, request.params.id, request.query),
    );

    done();
  };
}
