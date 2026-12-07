import { problemNameOf, problemResponses, type ProblemName } from "@customcrm/shared";
import type { FastifyError, FastifyInstance, RouteOptions } from "fastify";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";
import { HttpProblem, internalError, invalidRequest, notFound, rateLimited } from "./errors.ts";

declare module "fastify" {
  interface FastifyContextConfig {
    /**
     * The problems a route answers with itself. The response schemas for them are built from
     * this list, together with the framework's and the guard's problems, which every route
     * gets without declaring them.
     */
    problems?: readonly ProblemName[];
  }
}

/** Every request can be malformed, rate limited or fail unexpectedly. */
const FRAMEWORK_PROBLEMS: readonly ProblemName[] = [
  "invalid-request",
  "rate-limited",
  "internal-error",
];

/**
 * Adds problems a route can answer with to its declared problems, and rebuilds the route's
 * problem response schemas from all of them. Call it from an onRoute hook.
 */
export function declareProblems(route: RouteOptions, names: readonly ProblemName[]): void {
  const problems = [...(route.config?.problems ?? []), ...names];
  route.config = { ...route.config, problems };
  const response = route.schema?.response;
  route.schema = {
    ...route.schema,
    response: {
      ...(typeof response === "object" && response !== null ? response : {}),
      ...problemResponses(problems),
    },
  };
}

/**
 * Maps every error to a typed RFC 9457 problem response, which each route's response schemas
 * then check. Internal error details are logged but never sent to the client.
 */
export function registerProblemHandlers(app: FastifyInstance): void {
  app.addHook("onRoute", (route) => {
    declareProblems(route, FRAMEWORK_PROBLEMS);
  });

  app.setNotFoundHandler(() => {
    throw notFound("This address");
  });

  app.setErrorHandler((error: FastifyError | HttpProblem, request, reply) => {
    let problem: HttpProblem;
    if (error instanceof HttpProblem) {
      problem = error;
    } else if (hasZodFastifySchemaValidationErrors(error)) {
      problem = invalidRequest(
        400,
        error.validation.map((issue) => ({
          path: issue.instancePath,
          message: issue.message ?? "Invalid value",
        })),
      );
    } else if (error.statusCode === 429) {
      problem = rateLimited();
    } else if (
      error.statusCode !== undefined &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    ) {
      // The framework refused the request itself: malformed JSON, too large, wrong media type…
      problem = invalidRequest(error.statusCode, [{ path: "", message: error.message }]);
    } else {
      request.log.error({ err: error }, "Unhandled error");
      problem = internalError();
    }

    const name = problemNameOf(problem.problem.type);
    const declared = request.routeOptions.config.problems;
    if (declared !== undefined && name !== undefined && !declared.includes(name)) {
      // Still answered, but its response schema can't check it: declare it on the route.
      request.log.error({ problem: name }, "A route answered with a problem it doesn't declare");
    }

    return reply
      .code(problem.problem.status)
      .type("application/problem+json")
      .send({ ...problem.problem, instance: request.url });
  });
}
