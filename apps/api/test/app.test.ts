import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createDb, type Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { testDatabaseUrl } from "./db.ts";

const env = { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: false } as const;

describe("HTTP app (no database)", () => {
  let app: FastifyInstance;
  let db: Db;

  beforeAll(async () => {
    // Port 1 is never listening: any query fails fast with ECONNREFUSED.
    db = createDb("postgres://nobody:nothing@127.0.0.1:1/none");
    app = await buildApp({ env, db });
  });
  afterAll(async () => {
    await app.close();
    await db.destroy();
  });

  it("reports liveness without touching the database", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health/live" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("reports not ready when the database is unreachable", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health/ready" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: "unavailable" });
  });

  it("sends security headers", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health/live" });
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["strict-transport-security"]).toBeDefined();
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("answers unknown routes with an RFC 9457 problem", async () => {
    const res = await app.inject({ method: "GET", url: "/api/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.json()).toMatchObject({ status: 404, title: "Not Found" });
  });
});

const url = testDatabaseUrl();

describe.runIf(url)("HTTP app (with database)", () => {
  let app: FastifyInstance;
  let db: Db;

  beforeAll(async () => {
    db = createDb(url ?? "");
    app = await buildApp({ env, db });
  });
  afterAll(async () => {
    await app.close();
    await db.destroy();
  });

  it("reports ready when the database is reachable", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health/ready" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });
});
