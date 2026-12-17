import { oneTimePeriodSchema, stageListSchema } from "@customcrm/shared";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/**
 * Migration 0014 adds the Catalogue (#82): a starting list of Stages that Admins can then change,
 * and a one-time period of 12 months.
 */
describe.runIf(url)("the Catalogue as the migration leaves it", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    ({ db, cleanup } = await createMigratedSchema(url ?? ""));
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });

  it("starts with the Stages Qualified, Proposal and Negotiation, in that order", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/stages",
      headers: CSRF,
      cookies: await signIn(app, ADA),
    });
    expect(res.statusCode).toBe(200);
    const stages = stageListSchema.parse(res.json()).items;
    expect(stages.map(({ name, position }) => ({ name, position }))).toEqual([
      { name: "Qualified", position: 1 },
      { name: "Proposal", position: 2 },
      { name: "Negotiation", position: 3 },
    ]);
  });

  it("starts with a one-time period of 12 months", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/settings/one-time-period",
      headers: CSRF,
      cookies: await signIn(app, ADA),
    });
    expect(res.statusCode).toBe(200);
    expect(oneTimePeriodSchema.parse(res.json())).toEqual({ months: 12 });
  });
});
