import { describe, expect, it } from "vitest";
import {
  hasAdminPowersEverywhere,
  readIdleExpiresIn,
  roleIncludes,
  safeReturnPath,
} from "../src/auth.ts";

describe("safeReturnPath", () => {
  it("keeps a path within the app, with its query and fragment", () => {
    expect(safeReturnPath("/companies/1?search=acme#top")).toBe("/companies/1?search=acme#top");
  });

  it.each([
    ["an absolute URL", "https://evil.example/phish"],
    ["a protocol-relative URL", "//evil.example/phish"],
    ["a backslash trick", "/\\evil.example"],
    ["a script URL", "javascript:alert(1)"],
    ["a relative path", "companies"],
    ["an empty value", ""],
    ["a missing value", undefined],
    ["a control character", "/\n//evil.example"],
  ])("falls back to the start page for %s", (_case, input) => {
    expect(safeReturnPath(input)).toBe("/");
  });

  it("falls back to the start page for an overlong path", () => {
    expect(safeReturnPath(`/${"a".repeat(3000)}`)).toBe("/");
  });
});

describe("roleIncludes", () => {
  it("lets an Admin do everything a Member can, but not the reverse", () => {
    expect(roleIncludes("admin", "member")).toBe(true);
    expect(roleIncludes("admin", "admin")).toBe(true);
    expect(roleIncludes("member", "member")).toBe(true);
    expect(roleIncludes("member", "admin")).toBe(false);
  });

  it("keeps archiving for Admins", () => {
    expect(hasAdminPowersEverywhere("member")).toBe(false);
    expect(hasAdminPowersEverywhere("admin")).toBe(true);
  });
});

describe("readIdleExpiresIn", () => {
  it("reads the whole seconds the API sent", () => {
    expect(readIdleExpiresIn("3600")).toBe(3600);
    expect(readIdleExpiresIn("0")).toBe(0);
  });

  it.each([
    ["a missing header", null],
    ["an empty value", ""],
    ["a negative number", "-1"],
    ["a fraction", "12.5"],
    ["text", "soon"],
    ["an absurdly large number", "99999999999999"],
  ])("ignores %s", (_, value) => {
    expect(readIdleExpiresIn(value)).toBeUndefined();
  });
});
