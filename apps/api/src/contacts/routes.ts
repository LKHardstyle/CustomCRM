import {
  ARCHIVE_ROLE,
  archiveSchema,
  archivedCompanyPageSchema,
  archivedContactPersonPageSchema,
  companyCreateSchema,
  companyRestoreSchema,
  companyPageSchema,
  companySchema,
  companyUpdateSchema,
  contactPersonCreateSchema,
  contactPersonPageSchema,
  contactPersonRestoreSchema,
  contactPersonSchema,
  contactPersonUpdateSchema,
  historyPageSchema,
  historyQuerySchema,
  idParamsSchema,
  listQuerySchema,
  roleIncludes,
  type ProblemName,
} from "@customcrm/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { signedInSession } from "../auth/guard.ts";
import type { Db } from "../db/database.ts";
import * as repo from "./repository.ts";

/**
 * Route config: who may call a route, and the problems it answers with besides the guard's.
 * Members work with Companies and Contact persons; archiving, the Archived view and restoring
 * need a higher Role.
 */
const member = (...problems: ProblemName[]) => ({ access: "member" as const, problems });
const archiver = (...problems: ProblemName[]) => ({ access: ARCHIVE_ROLE, problems });

/** The signed-in User, who is the author of any change the request makes. */
const userId = (request: FastifyRequest): string => signedInSession(request).user.id;

/** Archived records stay with the Role that can archive them: others are told they're gone. */
const canSeeArchived = (request: FastifyRequest): boolean =>
  roleIncludes(signedInSession(request).user.role, ARCHIVE_ROLE);

export function contactsRoutes(db: Db): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    // ----- Companies -----

    app.get(
      "/companies",
      {
        config: member(),
        schema: { querystring: listQuerySchema, response: { 200: companyPageSchema } },
      },
      (request) => repo.listCompanies(db, request.query),
    );

    app.post(
      "/companies",
      {
        config: member("duplicate"),
        schema: { body: companyCreateSchema, response: { 201: companySchema } },
      },
      async (request, reply) =>
        reply.code(201).send(await repo.createCompany(db, request.body, userId(request))),
    );

    app.get(
      "/companies/:id",
      {
        config: member("not-found"),
        schema: { params: idParamsSchema, response: { 200: companySchema } },
      },
      (request) => repo.getCompany(db, request.params.id),
    );

    app.patch(
      "/companies/:id",
      {
        config: member("not-found", "stale-version", "duplicate"),
        schema: {
          params: idParamsSchema,
          body: companyUpdateSchema,
          response: { 200: companySchema },
        },
      },
      (request) => repo.updateCompany(db, request.params.id, request.body, userId(request)),
    );

    app.post(
      "/companies/:id/archive",
      {
        config: archiver("not-found", "stale-version"),
        schema: {
          params: idParamsSchema,
          body: archiveSchema,
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        await repo.archiveCompany(db, request.params.id, request.body.version, userId(request));
        return reply.code(204).send(null);
      },
    );

    app.post(
      "/companies/:id/restore",
      {
        config: archiver("not-found", "stale-version", "restore-clash", "duplicate"),
        schema: {
          params: idParamsSchema,
          body: companyRestoreSchema,
          response: { 200: companySchema },
        },
      },
      (request) =>
        repo.restoreCompany(db, request.params.id, request.body.version, userId(request)),
    );

    app.get(
      "/companies/:id/history",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: historyQuerySchema,
          response: { 200: historyPageSchema },
        },
      },
      (request) =>
        repo.companyHistory(db, request.params.id, request.query, canSeeArchived(request)),
    );

    // ----- Contact persons -----

    app.get(
      "/companies/:id/contact-persons",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: listQuerySchema,
          response: { 200: contactPersonPageSchema },
        },
      },
      (request) => repo.listContactPersons(db, request.params.id, request.query),
    );

    app.post(
      "/companies/:id/contact-persons",
      {
        config: member("not-found", "duplicate"),
        schema: {
          params: idParamsSchema,
          body: contactPersonCreateSchema,
          response: { 201: contactPersonSchema },
        },
      },
      async (request, reply) =>
        reply
          .code(201)
          .send(
            await repo.createContactPerson(db, request.params.id, request.body, userId(request)),
          ),
    );

    app.get(
      "/contact-persons/:id",
      {
        config: member("not-found"),
        schema: { params: idParamsSchema, response: { 200: contactPersonSchema } },
      },
      (request) => repo.getContactPerson(db, request.params.id),
    );

    app.patch(
      "/contact-persons/:id",
      {
        config: member("not-found", "stale-version", "duplicate"),
        schema: {
          params: idParamsSchema,
          body: contactPersonUpdateSchema,
          response: { 200: contactPersonSchema },
        },
      },
      (request) => repo.updateContactPerson(db, request.params.id, request.body, userId(request)),
    );

    app.post(
      "/contact-persons/:id/archive",
      {
        config: archiver("not-found", "stale-version"),
        schema: {
          params: idParamsSchema,
          body: archiveSchema,
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        await repo.archiveContactPerson(
          db,
          request.params.id,
          request.body.version,
          userId(request),
        );
        return reply.code(204).send(null);
      },
    );

    app.post(
      "/contact-persons/:id/restore",
      {
        config: archiver("not-found", "stale-version", "restore-clash", "duplicate"),
        schema: {
          params: idParamsSchema,
          body: contactPersonRestoreSchema,
          response: { 200: contactPersonSchema },
        },
      },
      (request) => repo.restoreContactPerson(db, request.params.id, request.body, userId(request)),
    );

    app.get(
      "/contact-persons/:id/history",
      {
        config: member("not-found"),
        schema: {
          params: idParamsSchema,
          querystring: historyQuerySchema,
          response: { 200: historyPageSchema },
        },
      },
      (request) =>
        repo.contactPersonHistory(db, request.params.id, request.query, canSeeArchived(request)),
    );

    // ----- Archived records (the Admins' Archived view) -----

    app.get(
      "/archived/companies",
      {
        config: archiver(),
        schema: { querystring: listQuerySchema, response: { 200: archivedCompanyPageSchema } },
      },
      (request) => repo.listArchivedCompanies(db, request.query),
    );

    app.get(
      "/archived/contact-persons",
      {
        config: archiver(),
        schema: {
          querystring: listQuerySchema,
          response: { 200: archivedContactPersonPageSchema },
        },
      },
      (request) => repo.listArchivedContactPersons(db, request.query),
    );

    done();
  };
}
