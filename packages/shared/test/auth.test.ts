import { describe, expect, it } from "vitest";
import { safeReturnPath } from "../src/auth.ts";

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
