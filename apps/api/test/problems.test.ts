import {
  isProblem,
  problemSchema,
  problemType,
  type Company,
  type ProblemName,
  type ProblemOf,
} from "@customcrm/shared";
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb, type Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { staleVersion } from "../src/http/errors.ts";
import { registerProblemHandlers } from "../src/http/problem.ts";
import { createMigratedSchema, resetDatabase, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();
const MISSING_ID = "00000000-0000-4000-8000-000000000000";

/** Asserts that a response is an RFC 9457 problem of this type, and returns it. */
function expectProblem<N extends ProblemName>(res: LightMyRequestResponse, name: N): ProblemOf<N> {
  expect(res.headers["content-type"]).toContain("application/problem+json");
  const problem = problemSchema.parse(res.json());
  expect(problem.type).toBe(problemType(name));
  if (!isProblem(problem, name)) throw new Error(`Expected ${name}, got ${problem.type}`);
  expect(problem.status).toBe(res.statusCode);
  return problem;
}

describe.runIf(url)("every problem has a type", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;
  let cookies: Record<string, string>;
  let errorLogs: string[] = [];

  beforeAll(async () => {
    ({ db, cleanup } = await createMigratedSchema(url ?? ""));
    app = await buildApp({
      env: { LOG_LEVEL: "error", NODE_ENV: "test", DEV_SIGN_IN: true },
      db,
      logStream: new Writable({
        write(chunk: Buffer, _encoding, done) {
          errorLogs.push(chunk.toString());
          done();
        },
      }),
    });
  });
  afterEach(() => {
    // Every problem answered above was declared by its route, so its schema checked it.
    expect(errorLogs.join("")).not.toContain("doesn't declare");
    errorLogs = [];
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });
  beforeEach(async () => {
    await resetDatabase(db);
    cookies = await signIn(app, { ...ADA, role: "admin" });
  });

  const call = (method: "GET" | "POST" | "PATCH", path: string, payload?: object) =>
    app.inject({
      method,
      url: `/api${path}`,
      headers: CSRF,
      cookies,
      ...(payload === undefined ? {} : { payload }),
    });

  async function createCompany(name = "Acme GmbH"): Promise<Company> {
    const res = await call("POST", "/companies", { name });
    expect(res.statusCode).toBe(201);
    return res.json<Company>();
  }

  describe("invalid-request", () => {
    it("names the fields that fail validation", async () => {
      const problem = expectProblem(await call("POST", "/companies", {}), "invalid-request");
      expect(problem.errors.map((e) => e.path)).toContain("/name");
    });

    it("covers a body that isn't JSON, as the whole body", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/companies",
        headers: { ...CSRF, "content-type": "application/json" },
        cookies,
        payload: "{not json",
      });
      expect(res.statusCode).toBe(400);
      const { errors } = expectProblem(res, "invalid-request");
      expect(errors.map((e) => e.path)).toEqual([""]);
    });

    it("keeps the framework's status for a body of the wrong media type", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/companies",
        headers: { ...CSRF, "content-type": "application/xml" },
        cookies,
        payload: "<company>Acme</company>",
      });
      expect(res.statusCode).toBe(415);
      expectProblem(res, "invalid-request");
    });
  });

  it("no-session", async () => {
    expectProblem(await app.inject({ method: "GET", url: "/api/companies" }), "no-session");
  });

  it("role-required", async () => {
    const company = await createCompany();
    cookies = await signIn(app, { ...ADA, role: "member" });
    const res = await call("POST", `/companies/${company.id}/archive`, { version: 1 });
    expect(res.statusCode).toBe(403);
    expectProblem(res, "role-required");
  });

  it("csrf-header-missing, also on public routes", async () => {
    const withoutHeader = (path: string) =>
      app.inject({ method: "POST", url: `/api${path}`, cookies, payload: {} });
    expectProblem(await withoutHeader("/companies"), "csrf-header-missing");
    expectProblem(await withoutHeader("/auth/sign-out"), "csrf-header-missing");
  });

  it("not-found, for a record and for a route", async () => {
    expectProblem(await call("GET", `/companies/${MISSING_ID}`), "not-found");
    expectProblem(await call("GET", `/contact-persons/${MISSING_ID}`), "not-found");
    expectProblem(await call("GET", "/nope"), "not-found");
  });

  it("stale-version", async () => {
    const company = await createCompany();
    const res = await call("PATCH", `/companies/${company.id}`, { name: "New", version: 7 });
    expect(res.statusCode).toBe(409);
    expectProblem(res, "stale-version");
  });

  describe("duplicate", () => {
    it("names the company's name as the field in use", async () => {
      await createCompany("Acme GmbH");
      const res = await call("POST", "/companies", { name: "Acme GmbH" });
      expect(res.statusCode).toBe(409);
      expect(expectProblem(res, "duplicate").errors).toEqual([
        { path: "/name", message: "A company with this name already exists." },
      ]);
    });

    it("names a Contact person's email address as the field in use", async () => {
      const company = await createCompany();
      const contactPerson = { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" };
      expect(
        (await call("POST", `/companies/${company.id}/contact-persons`, contactPerson)).statusCode,
      ).toBe(201);
      const res = await call("POST", `/companies/${company.id}/contact-persons`, contactPerson);
      expect(expectProblem(res, "duplicate").errors).toEqual([
        { path: "/email", message: "A Contact person with this email address already exists." },
      ]);
    });
  });

  it("sign-in-unavailable", async () => {
    const closed = await buildApp({
      env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: false },
      db,
    });
    try {
      const res = await closed.inject({ method: "GET", url: "/api/auth/sign-in" });
      expect(res.statusCode).toBe(503);
      expectProblem(res, "sign-in-unavailable");
    } finally {
      await closed.close();
    }
  });

  it("rate-limited", async () => {
    const answers: LightMyRequestResponse[] = [];
    for (let i = 0; i < 301; i += 1) answers.push(await call("GET", "/companies"));
    const limited = answers.at(-1);
    expect(limited?.statusCode).toBe(429);
    if (limited !== undefined) expectProblem(limited, "rate-limited");
  });
});

describe("every problem has a type (no database)", () => {
  it("internal-error, without showing why", async () => {
    // Port 1 is never listening: any query fails fast with ECONNREFUSED.
    const db = createDb("postgres://nobody:nothing@127.0.0.1:1/none");
    const app = await buildApp({
      env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true },
      db,
    });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/dev-sign-in",
        headers: CSRF,
        payload: ADA,
      });
      expect(res.statusCode).toBe(500);
      expectProblem(res, "internal-error");
      expect(res.body).not.toContain("ECONNREFUSED");
    } finally {
      await app.close();
      await db.destroy();
    }
  });
});

describe("a problem the route doesn't declare", () => {
  /** A bare app whose one route answers with stale-version, which it doesn't declare. */
  async function appThatForgets(production: boolean): Promise<FastifyInstance> {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    registerProblemHandlers(app, { production });
    app.get("/forgets", { config: { problems: ["not-found"] } }, () => {
      throw staleVersion();
    });
    await app.ready();
    return app;
  }

  it("is named in the answer outside production, so a failing test says what to declare", async () => {
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const app = await appThatForgets(false);
    const res = await app.inject({ method: "GET", url: "/forgets" });
    expect(res.statusCode).toBe(500);
    expect(expectProblem(res, "internal-error").detail).toContain('"stale-version"');
    // Also on stderr, for a test that only looks at the status code.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("GET /forgets"), "UndeclaredProblem");
    warn.mockRestore();
    await app.close();
  });

  it("is still answered in production, so a forgotten declaration never takes a route down", async () => {
    const app = await appThatForgets(true);
    const res = await app.inject({ method: "GET", url: "/forgets" });
    expectProblem(res, "stale-version");
    await app.close();
  });
});
