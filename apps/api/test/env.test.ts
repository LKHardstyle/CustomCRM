import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.ts";

const ENTRA = {
  ENTRA_DISCOVERY_URL:
    "https://login.microsoftonline.com/11111111-1111-4111-8111-111111111111/v2.0/.well-known/openid-configuration",
  ENTRA_CLIENT_ID: "22222222-2222-4222-8222-222222222222",
  ENTRA_CLIENT_SECRET: "client-secret-value",
  ENTRA_REDIRECT_URL: "https://crm.example/api/auth/callback",
  ENTRA_CRM_GROUP_ID: "33333333-3333-4333-8333-333333333333",
  ENTRA_ADMIN_GROUP_ID: "44444444-4444-4444-8444-444444444444",
  SESSION_SECRET: "a-session-secret-of-at-least-32-characters",
};

describe("loadEnv", () => {
  const valid = {
    NODE_ENV: "production",
    DATABASE_URL: "postgres://user:secret@db:5432/crm",
    ...ENTRA,
  };
  const development = { NODE_ENV: "development", DATABASE_URL: valid.DATABASE_URL };

  describe("Entra settings", () => {
    it("are read as one group", () => {
      expect(loadEnv(valid).ENTRA).toEqual({
        discoveryUrl: ENTRA.ENTRA_DISCOVERY_URL,
        clientId: ENTRA.ENTRA_CLIENT_ID,
        clientSecret: ENTRA.ENTRA_CLIENT_SECRET,
        redirectUrl: ENTRA.ENTRA_REDIRECT_URL,
        crmGroupId: ENTRA.ENTRA_CRM_GROUP_ID,
        adminGroupId: ENTRA.ENTRA_ADMIN_GROUP_ID,
        sessionSecret: ENTRA.SESSION_SECRET,
      });
    });

    it("may be left out outside production", () => {
      expect(loadEnv(development).ENTRA).toBeUndefined();
      // An empty value in .env counts as not set.
      expect(loadEnv({ ...development, ENTRA_CLIENT_ID: "" }).ENTRA).toBeUndefined();
    });

    it.each(Object.keys(ENTRA))("refuses to start in production without %s", (name) => {
      const rest = Object.fromEntries(Object.entries(valid).filter(([key]) => key !== name));
      expect(() => loadEnv(rest)).toThrow(new RegExp(name));
    });

    it("refuses half a configuration outside production", () => {
      expect(() => loadEnv({ ...development, ENTRA_CLIENT_ID: ENTRA.ENTRA_CLIENT_ID })).toThrow(
        /ENTRA_DISCOVERY_URL/,
      );
    });

    it("requires a long session secret", () => {
      expect(() => loadEnv({ ...valid, SESSION_SECRET: "short" })).toThrow(/SESSION_SECRET/);
    });

    it("requires HTTPS for Entra, and for the redirect URL in production", () => {
      expect(() =>
        loadEnv({ ...valid, ENTRA_DISCOVERY_URL: "http://login.example/.well-known" }),
      ).toThrow(/ENTRA_DISCOVERY_URL/);
      expect(() =>
        loadEnv({ ...valid, ENTRA_REDIRECT_URL: "http://crm.example/api/auth/callback" }),
      ).toThrow(/ENTRA_REDIRECT_URL/);
      expect(
        loadEnv({
          ...development,
          ...ENTRA,
          ENTRA_REDIRECT_URL: "http://localhost:5173/api/auth/callback",
        }).ENTRA?.redirectUrl,
      ).toBe("http://localhost:5173/api/auth/callback");
    });

    it("requires two different groups", () => {
      expect(() => loadEnv({ ...valid, ENTRA_ADMIN_GROUP_ID: ENTRA.ENTRA_CRM_GROUP_ID })).toThrow(
        /ENTRA_ADMIN_GROUP_ID/,
      );
      expect(() => loadEnv({ ...valid, ENTRA_CRM_GROUP_ID: "crm-users" })).toThrow(
        /ENTRA_CRM_GROUP_ID/,
      );
    });

    it("never echoes the secrets", () => {
      let message = "";
      try {
        loadEnv({ ...valid, SESSION_SECRET: "hunter2", ENTRA_CLIENT_SECRET: "" });
      } catch (error) {
        message = String(error);
      }
      expect(message).toMatch(/SESSION_SECRET/);
      expect(message).not.toContain("hunter2");
      expect(message).not.toContain(ENTRA.ENTRA_CLIENT_SECRET);
    });
  });

  it("applies defaults", () => {
    expect(loadEnv(valid)).toMatchObject({ HOST: "127.0.0.1", PORT: 3000, LOG_LEVEL: "info" });
  });

  it("uses EUR unless another ISO 4217 currency is configured", () => {
    expect(loadEnv(valid).CURRENCY).toBe("EUR");
    expect(loadEnv({ ...valid, CURRENCY: "CHF" }).CURRENCY).toBe("CHF");
    for (const CURRENCY of ["eur", "EURO", "XYZ", ""]) {
      expect(() => loadEnv({ ...valid, CURRENCY })).toThrow(/CURRENCY/);
    }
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
