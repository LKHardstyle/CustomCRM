import { roleLabels, type Role } from "@customcrm/shared";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { Access } from "../src/auth/guard.ts";
import { contactsRoutes } from "../src/contacts/routes.ts";
import { createDb } from "../src/db/database.ts";

const DOC = join(import.meta.dirname, "../../../docs/domain/contacts.md");

/** "GET /api/companies Member": one line per route, as the doc's API table lists them. */
function routeLine(method: string, path: string, access: Access | undefined): string {
  const role = access === undefined || access === "public" ? String(access) : roleLabels[access];
  return `${method} ${path} ${role}`;
}

/** The rows of the API table in docs/domain/contacts.md. */
async function documentedRoutes(): Promise<string[]> {
  const doc = await readFile(DOC, "utf8");
  const roles = new Map<string, Role>(
    Object.entries(roleLabels).map(([role, label]) => [label, role as Role]),
  );
  const rows = [...doc.matchAll(/^\| (GET|POST|PATCH|PUT|DELETE) +\| `([^`]+)` +\| (\w+) +\|/gm)];
  return rows.map(([, method = "", path = "", label = ""]) =>
    routeLine(method, path, roles.get(label)),
  );
}

/** Every contacts route the API serves, with the Role it declares. */
async function servedRoutes(): Promise<string[]> {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const routes: string[] = [];
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      // HEAD is added for every GET; the table lists only GET.
      if (method !== "HEAD") routes.push(routeLine(method, route.url, route.config?.access));
    }
  });
  // Only the route definitions are needed: the database is never reached.
  const db = createDb("postgres://unused@127.0.0.1:1/unused");
  await app.register(contactsRoutes(db), { prefix: "/api" });
  await app.ready();
  await app.close();
  await db.destroy();
  return routes;
}

it("lists every contacts route, with its Role, in the API table of docs/domain/contacts.md", async () => {
  const served = await servedRoutes();
  expect(served.length).toBeGreaterThan(0);
  expect((await documentedRoutes()).sort()).toEqual(served.sort());
});
