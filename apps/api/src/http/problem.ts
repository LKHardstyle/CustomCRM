import type { Problem } from "@customcrm/shared";
import type { FastifyError, FastifyInstance } from "fastify";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";
import { HttpProblem } from "./errors.ts";

/**
 * Maps every error to an RFC 9457 problem response.
 * Internal error details are logged but never sent to the client.
 */
export function registerProblemHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    const body: Problem = {
      type: "about:blank",
      title: "Not Found",
      status: 404,
      instance: request.url,
    };
    return reply.code(404).type("application/problem+json").send(body);
  });

  app.setErrorHandler((error: FastifyError | HttpProblem, request, reply) => {
    if (error instanceof HttpProblem) {
      const body: Problem = {
        type: "about:blank",
        title: error.title,
        status: error.status,
        ...(error.detail === undefined ? {} : { detail: error.detail }),
        instance: request.url,
      };
      return reply.code(error.status).type("application/problem+json").send(body);
    }

    if (hasZodFastifySchemaValidationErrors(error)) {
      const body: Problem = {
        type: "about:blank",
        title: "Bad Request",
        status: 400,
        detail: "The request is invalid.",
        instance: request.url,
        errors: error.validation.map((issue) => ({
          path: issue.instancePath,
          message: issue.message ?? "Invalid value",
        })),
      };
      return reply.code(400).type("application/problem+json").send(body);
    }

    const status =
      error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 600
        ? error.statusCode
        : 500;
    if (status >= 500) {
      request.log.error({ err: error }, "Unhandled error");
    }
    const body: Problem = {
      type: "about:blank",
      title: status >= 500 ? "Internal Server Error" : error.message,
      status,
      instance: request.url,
    };
    return reply.code(status).type("application/problem+json").send(body);
  });
}
