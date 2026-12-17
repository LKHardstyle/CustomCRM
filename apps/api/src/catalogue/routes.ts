import {
  idParamsSchema,
  oneTimePeriodSchema,
  productCreateSchema,
  productListQuerySchema,
  productListSchema,
  productSchema,
  productUpdateSchema,
  stageListSchema,
} from "@customcrm/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { admin, member } from "../auth/route-access.ts";
import type { Db } from "../db/database.ts";
import * as repo from "./repository.ts";

/**
 * The Catalogue: every User reads it, and only Admins change it.
 *
 * @param currency The one currency the CRM uses (ISO 4217); prices are in its minor unit.
 */
export function catalogueRoutes(db: Db, currency: string): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.get(
      "/products",
      {
        config: member(),
        schema: { querystring: productListQuerySchema, response: { 200: productListSchema } },
      },
      async (request) => ({ currency, items: await repo.listProducts(db, request.query) }),
    );

    app.post(
      "/products",
      {
        config: admin("duplicate"),
        schema: { body: productCreateSchema, response: { 201: productSchema } },
      },
      async (request, reply) => reply.code(201).send(await repo.addProduct(db, request.body)),
    );

    // Renames, reprices or retires it. There is no deletion: past Deals and Contracts refer to it.
    app.patch(
      "/products/:id",
      {
        config: admin("not-found", "stale-version", "duplicate"),
        schema: {
          params: idParamsSchema,
          body: productUpdateSchema,
          response: { 200: productSchema },
        },
      },
      (request) => repo.updateProduct(db, request.params.id, request.body),
    );

    app.get(
      "/stages",
      { config: member(), schema: { response: { 200: stageListSchema } } },
      async () => ({ items: await repo.listStages(db) }),
    );

    app.get(
      "/settings/one-time-period",
      { config: member(), schema: { response: { 200: oneTimePeriodSchema } } },
      () => repo.getOneTimePeriod(db),
    );

    app.put(
      "/settings/one-time-period",
      {
        config: admin(),
        schema: { body: oneTimePeriodSchema, response: { 200: oneTimePeriodSchema } },
      },
      (request) => repo.setOneTimePeriod(db, request.body),
    );

    done();
  };
}
