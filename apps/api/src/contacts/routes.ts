import {
  ARCHIVE_ROLE,
  archiveSchema,
  companyCreateSchema,
  companyPageSchema,
  companySchema,
  companyUpdateSchema,
  employeeCreateSchema,
  employeePageSchema,
  employeeSchema,
  employeeUpdateSchema,
  idParamsSchema,
  listQuerySchema,
  problemSchema,
} from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Db } from "../db/database.ts";
import * as repo from "./repository.ts";

const errors = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  404: problemSchema,
  409: problemSchema,
  // The recheck with Entra couldn't be done (see auth/sessions.ts).
  503: problemSchema,
};

/** Members work with Companies and Contact persons; archiving needs a higher Role. */
const memberAccess = { access: "member" } as const;
const archiveAccess = { access: ARCHIVE_ROLE };

export function contactsRoutes(db: Db): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    // ----- Companies -----

    app.get(
      "/companies",
      {
        config: memberAccess,
        schema: { querystring: listQuerySchema, response: { 200: companyPageSchema, ...errors } },
      },
      (request) => repo.listCompanies(db, request.query),
    );

    app.post(
      "/companies",
      {
        config: memberAccess,
        schema: { body: companyCreateSchema, response: { 201: companySchema, ...errors } },
      },
      async (request, reply) => reply.code(201).send(await repo.createCompany(db, request.body)),
    );

    app.get(
      "/companies/:id",
      {
        config: memberAccess,
        schema: { params: idParamsSchema, response: { 200: companySchema, ...errors } },
      },
      (request) => repo.getCompany(db, request.params.id),
    );

    app.patch(
      "/companies/:id",
      {
        config: memberAccess,
        schema: {
          params: idParamsSchema,
          body: companyUpdateSchema,
          response: { 200: companySchema, ...errors },
        },
      },
      (request) => repo.updateCompany(db, request.params.id, request.body),
    );

    app.post(
      "/companies/:id/archive",
      {
        config: archiveAccess,
        schema: {
          params: idParamsSchema,
          body: archiveSchema,
          response: { 204: z.null(), ...errors },
        },
      },
      async (request, reply) => {
        await repo.archiveCompany(db, request.params.id, request.body.version);
        return reply.code(204).send(null);
      },
    );

    // ----- Employees -----

    app.get(
      "/companies/:id/employees",
      {
        config: memberAccess,
        schema: {
          params: idParamsSchema,
          querystring: listQuerySchema,
          response: { 200: employeePageSchema, ...errors },
        },
      },
      (request) => repo.listEmployees(db, request.params.id, request.query),
    );

    app.post(
      "/companies/:id/employees",
      {
        config: memberAccess,
        schema: {
          params: idParamsSchema,
          body: employeeCreateSchema,
          response: { 201: employeeSchema, ...errors },
        },
      },
      async (request, reply) =>
        reply.code(201).send(await repo.createEmployee(db, request.params.id, request.body)),
    );

    app.get(
      "/employees/:id",
      {
        config: memberAccess,
        schema: { params: idParamsSchema, response: { 200: employeeSchema, ...errors } },
      },
      (request) => repo.getEmployee(db, request.params.id),
    );

    app.patch(
      "/employees/:id",
      {
        config: memberAccess,
        schema: {
          params: idParamsSchema,
          body: employeeUpdateSchema,
          response: { 200: employeeSchema, ...errors },
        },
      },
      (request) => repo.updateEmployee(db, request.params.id, request.body),
    );

    app.post(
      "/employees/:id/archive",
      {
        config: archiveAccess,
        schema: {
          params: idParamsSchema,
          body: archiveSchema,
          response: { 204: z.null(), ...errors },
        },
      },
      async (request, reply) => {
        await repo.archiveEmployee(db, request.params.id, request.body.version);
        return reply.code(204).send(null);
      },
    );

    done();
  };
}
