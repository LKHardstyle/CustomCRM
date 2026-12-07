import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";

const LIMIT = 300;

describe("rate limit", () => {
  let app: FastifyInstance;
  let db: Db;

  beforeEach(async () => {
    // Never queried by these requests.
    db = createDb("postgres://nobody:nothing@127.0.0.1:1/none");
    app = await buildApp({
      env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: false },
      db,
    });
  });
  afterEach(async () => {
    await app.close();
    await db.destroy();
  });

  async function statuses(times: number, send: () => Promise<LightMyRequestResponse>) {
    const answers: number[] = [];
    for (let i = 0; i < times; i += 1) answers.push((await send()).statusCode);
    return answers;
  }

  it("counts every request of a client, also those answered 401", async () => {
    const answers = await statuses(LIMIT + 1, () =>
      app.inject({ method: "GET", url: "/api/companies" }),
    );
    expect(answers.slice(0, LIMIT).every((status) => status === 401)).toBe(true);
    expect(answers.at(-1)).toBe(429);
  });

  it("counts requests refused for the CSRF header", async () => {
    const answers = await statuses(LIMIT + 1, () =>
      app.inject({ method: "POST", url: "/api/auth/sign-out" }),
    );
    expect(answers.at(0)).toBe(403);
    expect(answers.at(-1)).toBe(429);
  });

  it("counts requests to unknown addresses", async () => {
    const answers = await statuses(LIMIT + 1, () =>
      app.inject({ method: "GET", url: "/api/nope" }),
    );
    expect(answers.at(0)).toBe(404);
    expect(answers.at(-1)).toBe(429);
  });

  it("never limits the health checks", async () => {
    const answers = await statuses(LIMIT + 10, () =>
      app.inject({ method: "GET", url: "/api/health/live" }),
    );
    expect(answers.every((status) => status === 200)).toBe(true);
  });
});
