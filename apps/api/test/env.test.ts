import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.ts";

describe("loadEnv", () => {
  const valid = {
    NODE_ENV: "production",
    DATABASE_URL: "postgres://user:secret@db:5432/crm",
  };

  it("applies defaults", () => {
    expect(loadEnv(valid)).toMatchObject({ HOST: "127.0.0.1", PORT: 3000, LOG_LEVEL: "info" });
  });

  it("rejects a non-Postgres database URL", () => {
    expect(() => loadEnv({ ...valid, DATABASE_URL: "mysql://db/crm" })).toThrow(/DATABASE_URL/);
  });

  it("keeps the development sign-in off unless switched on", () => {
    expect(loadEnv(valid).DEV_SIGN_IN).toBe(false);
    expect(loadEnv({ ...valid, NODE_ENV: "development", DEV_SIGN_IN: "true" }).DEV_SIGN_IN).toBe(
      true,
    );
    expect(loadEnv({ ...valid, NODE_ENV: "test", DEV_SIGN_IN: "false" }).DEV_SIGN_IN).toBe(false);
  });

  it("refuses to start in production with the development sign-in switched on", () => {
    expect(() => loadEnv({ ...valid, DEV_SIGN_IN: "true" })).toThrow(/DEV_SIGN_IN/);
  });

  it("rejects an unclear development sign-in switch", () => {
    expect(() => loadEnv({ ...valid, NODE_ENV: "development", DEV_SIGN_IN: "yes" })).toThrow(
      /DEV_SIGN_IN/,
    );
  });

  it("never echoes secret values in errors", () => {
    expect(() => loadEnv({ ...valid, PORT: "not-a-port" })).toThrow(/PORT/);
    try {
      loadEnv({ NODE_ENV: "production", DATABASE_URL: "postgres://user:hunter2@" });
    } catch (error) {
      expect(String(error)).not.toContain("hunter2");
    }
  });
});
