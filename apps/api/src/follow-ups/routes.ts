import {
  archivedFollowUpPageSchema,
  archivedFollowUpQuerySchema,
  followUpArchiveSchema,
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
import { z } from "zod";
import { actor, adminPowers, member, userId } from "../auth/route-access.ts";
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
      (request) => repo.getFollowUp(db, request.params.id, actor(request)),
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
      (request) => repo.followUpHistory(db, request.params.id, request.query, actor(request)),
    );

    // Admins, and the Owners of its Company; any other Member gets 403, its creator included.
    app.post(
      "/follow-ups/:id/archive",
      {
        config: adminPowers("not-found", "stale-version"),
        schema: {
          params: idParamsSchema,
          body: followUpArchiveSchema,
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        await repo.archiveFollowUp(db, request.params.id, request.body, actor(request));
        return reply.code(204).send(null);
      },
    );

    // Refused (409 company-archived) while its Company is archived: restore the Company instead.
    app.post(
      "/follow-ups/:id/restore",
      {
        config: adminPowers("not-found", "stale-version", "company-archived"),
        schema: {
          params: idParamsSchema,
          body: followUpArchiveSchema,
          response: { 200: followUpSchema },
        },
      },
      (request) => repo.restoreFollowUp(db, request.params.id, request.body, actor(request)),
    );

    // The Archived view: archived Follow-ups, most recently archived first, of the Companies the
    // User has an Admin's powers at.
    app.get(
      "/archived/follow-ups",
      {
        config: member(),
        schema: {
          querystring: archivedFollowUpQuerySchema,
          response: { 200: archivedFollowUpPageSchema },
        },
      },
      (request) => repo.listArchivedFollowUps(db, request.query, actor(request)),
    );

    done();
  };
}
