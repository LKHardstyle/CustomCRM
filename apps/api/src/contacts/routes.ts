import {
  ARCHIVE_ROLE,
  archiveSchema,
  companyCreateSchema,
  companyPageSchema,
  companySchema,
  companyUpdateSchema,
  contactPersonCreateSchema,
  contactPersonPageSchema,
  contactPersonSchema,
  contactPersonUpdateSchema,
  idParamsSchema,
  listQuerySchema,
  type ProblemName,
} from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Db } from "../db/database.ts";
import * as repo from "./repository.ts";

/**
 * Route config: who may call a route, and the problems it answers with besides the guard's.
 * Members work with Companies and Contact persons; archiving needs a higher Role.
 */
const member = (...problems: ProblemName[]) => ({ access: "member" as const, problems });
const archiver = (...problems: ProblemName[]) => ({ access: ARCHIVE_ROLE, problems });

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
      async (request, reply) => reply.code(201).send(await repo.createCompany(db, request.body)),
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
      (request) => repo.updateCompany(db, request.params.id, request.body),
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
        await repo.archiveCompany(db, request.params.id, request.body.version);
        return reply.code(204).send(null);
      },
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
        reply.code(201).send(await repo.createContactPerson(db, request.params.id, request.body)),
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
      (request) => repo.updateContactPerson(db, request.params.id, request.body),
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
        await repo.archiveContactPerson(db, request.params.id, request.body.version);
        return reply.code(204).send(null);
      },
    );

    done();
  };
}
