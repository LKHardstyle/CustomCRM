import { roleLabels, type Role } from "@customcrm/shared";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import type { Access } from "../src/auth/guard.ts";
import { catalogueRoutes } from "../src/catalogue/routes.ts";
import { contactsRoutes } from "../src/contacts/routes.ts";
import { contractsRoutes } from "../src/contracts/routes.ts";
import { createDb, type Db } from "../src/db/database.ts";
import { dealsRoutes } from "../src/deals/routes.ts";
import { followUpsRoutes } from "../src/follow-ups/routes.ts";
import { interactionsRoutes } from "../src/interactions/routes.ts";
import { searchRoutes } from "../src/search/routes.ts";

const DOMAIN_DOCS = join(import.meta.dirname, "../../../docs/domain");

/** "GET /api/companies Member": one line per route, as the doc's API table lists them. */
function routeLine(method: string, path: string, access: Access | undefined): string {
  const role = access === undefined || access === "public" ? String(access) : roleLabels[access];
  return `${method} ${path} ${role}`;
}

/** The rows of the API table in a doc of docs/domain. */
async function documentedRoutes(file: string): Promise<string[]> {
  const doc = await readFile(join(DOMAIN_DOCS, file), "utf8");
  const roles = new Map<string, Role>(
    Object.entries(roleLabels).map(([role, label]) => [label, role as Role]),
  );
  const rows = [...doc.matchAll(/^\| (GET|POST|PATCH|PUT|DELETE) +\| `([^`]+)` +\| (\w+) +\|/gm)];
  return rows.map(([, method = "", path = "", label = ""]) =>
    routeLine(method, path, roles.get(label)),
  );
}

/** Every route of these routes the API serves, with the Role it declares. */
async function servedRoutes(routes: (db: Db) => FastifyPluginCallbackZod): Promise<string[]> {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const served: string[] = [];
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      // HEAD is added for every GET; the table lists only GET.
      if (method !== "HEAD") served.push(routeLine(method, route.url, route.config?.access));
    }
  });
  // Only the route definitions are needed: the database is never reached.
  const db = createDb("postgres://unused@127.0.0.1:1/unused");
  await app.register(routes(db), { prefix: "/api" });
  await app.ready();
  await app.close();
  await db.destroy();
  return served;
}

it.each([
  { file: "contacts.md", routes: contactsRoutes },
  { file: "interactions.md", routes: (db: Db) => interactionsRoutes(db, () => new Date()) },
  { file: "follow-ups.md", routes: (db: Db) => followUpsRoutes(db, () => new Date()) },
  { file: "catalogue.md", routes: (db: Db) => catalogueRoutes(db, "EUR", () => new Date()) },
  { file: "deals.md", routes: (db: Db) => dealsRoutes(db, "EUR", () => new Date()) },
  { file: "contracts.md", routes: (db: Db) => contractsRoutes(db, "EUR", () => new Date()) },
  { file: "search.md", routes: searchRoutes },
])(
  "lists every route, with its Role, in the API table of docs/domain/$file",
  async ({ file, routes }) => {
    const served = await servedRoutes(routes);
    expect(served.length).toBeGreaterThan(0);
    expect((await documentedRoutes(file)).sort()).toEqual(served.sort());
  },
);
