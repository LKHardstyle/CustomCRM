import { oneTimePeriodSchema, problemSchema, problemType } from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { interactionsBed } from "./interactions-bed.ts";
import { ADA, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/** The Catalogue (#82): Products, Stages and the one-time period, kept by Admins. */
describe.runIf(url)("the Catalogue", () => {
  const t = interactionsBed(url ?? "");

  /** From here on, calls are made by an Admin. */
  async function asAdmin(): Promise<void> {
    t.cookies = await signIn(t.app, { ...ADA, entraObjectId: "admin", role: "admin" });
  }

  function expectRoleRequired(res: LightMyRequestResponse): void {
    expect(res.statusCode).toBe(403);
    expect(problemSchema.parse(res.json()).type).toBe(problemType("role-required"));
  }

  describe("the one-time period", () => {
    const period = async () => {
      const res = await t.call("GET", "/settings/one-time-period");
      expect(res.statusCode).toBe(200);
      return oneTimePeriodSchema.parse(res.json()).months;
    };

    it("is read by any User and set by an Admin", async () => {
      expect(await period()).toBe(12);
      await asAdmin();
      const res = await t.call("PUT", "/settings/one-time-period", { months: 6 });
      expect(res.statusCode).toBe(200);
      expect(oneTimePeriodSchema.parse(res.json())).toEqual({ months: 6 });

      t.cookies = await signIn(t.app, ADA);
      expect(await period()).toBe(6);
    });

    it.each([1, 120])("may be set to %i months", async (months) => {
      await asAdmin();
      const res = await t.call("PUT", "/settings/one-time-period", { months });
      expect(res.statusCode).toBe(200);
      expect(await period()).toBe(months);
    });

    it.each([0, 121, 1.5])("is 400 at /months when set to %s", async (months) => {
      await asAdmin();
      const res = await t.call("PUT", "/settings/one-time-period", { months });
      expect(t.invalidPaths(res)).toEqual(["/months"]);
      expect(await period()).toBe(12);
    });

    it("can't be set by a Member", async () => {
      expectRoleRequired(await t.call("PUT", "/settings/one-time-period", { months: 6 }));
      expect(await period()).toBe(12);
    });
  });
});
