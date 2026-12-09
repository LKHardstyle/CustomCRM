import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  isProblem,
  PROBLEM_STATUS,
  problemNameOf,
  problemNameSchema,
  problemResponses,
  problemSchema,
  problemType,
} from "../src/problem.ts";

describe("problem types", () => {
  it("are URNs on the wire, named by their short name in code", () => {
    expect(problemType("stale-version")).toBe("urn:customcrm:problem:stale-version");
    expect(problemNameOf("urn:customcrm:problem:stale-version")).toBe("stale-version");
    expect(problemNameOf("about:blank")).toBeUndefined();
  });

  it("are each accepted by problemSchema", () => {
    const accepted = problemSchema.options.map((option) => option.shape.type.value);
    expect(accepted.sort()).toEqual(problemNameSchema.options.map(problemType).sort());
  });

  it("each have one status", () => {
    expect(PROBLEM_STATUS).toMatchObject({
      "no-session": 401,
      "role-required": 403,
      "stale-version": 409,
      duplicate: 409,
      "access-check-unavailable": 503,
    });
  });
});

describe("problemSchema", () => {
  it("accepts a typed problem", () => {
    const parsed = problemSchema.parse({
      type: problemType("stale-version"),
      title: "Conflict",
      status: 409,
      detail: "Someone else changed this record since you loaded it. Reload and try again.",
    });
    expect(parsed.type).toBe(problemType("stale-version"));
  });

  it("requires a duplicate to say which field is taken", () => {
    const duplicate = { type: problemType("duplicate"), title: "Conflict", status: 409 };
    expect(problemSchema.safeParse(duplicate).success).toBe(false);
    expect(
      problemSchema.safeParse({
        ...duplicate,
        errors: [{ path: "/name", message: "A company with this name already exists." }],
      }).success,
    ).toBe(true);
  });

  it.each([
    ["an untyped problem", { type: "about:blank", title: "Conflict", status: 409 }],
    ["an unknown type", { type: "urn:customcrm:problem:nope", title: "Nope", status: 400 }],
    ["the wrong status for its type", { type: problemType("no-session"), title: "X", status: 403 }],
  ])("rejects %s", (_, value) => {
    expect(problemSchema.safeParse(value).success).toBe(false);
  });

  it("lets invalid-request keep the framework's status", () => {
    const tooLarge = {
      type: problemType("invalid-request"),
      title: "Payload Too Large",
      status: 413,
      errors: [{ path: "", message: "The request is too large." }],
    };
    expect(problemSchema.safeParse(tooLarge).success).toBe(true);
    expect(problemSchema.safeParse({ ...tooLarge, status: 500 }).success).toBe(false);
  });
});

describe("problemResponses", () => {
  it("builds one schema per status, accepting exactly the named problems", () => {
    const responses = problemResponses(["not-found", "stale-version", "duplicate"]);
    expect(Object.keys(responses).sort()).toEqual(["404", "409"]);

    const conflict: z.ZodType = responses[409] ?? z.never();
    expect(
      conflict.safeParse({ type: problemType("stale-version"), title: "Conflict", status: 409 })
        .success,
    ).toBe(true);
    expect(
      conflict.safeParse({
        type: problemType("duplicate"),
        title: "Conflict",
        status: 409,
        errors: [{ path: "/name", message: "Taken." }],
      }).success,
    ).toBe(true);
    // A 404 problem is not a 409 answer.
    expect(
      conflict.safeParse({ type: problemType("not-found"), title: "Not Found", status: 404 })
        .success,
    ).toBe(false);
  });
});

describe("isProblem", () => {
  it("tells a problem's kind, so its fields can be used", () => {
    const problem = problemSchema.parse({
      type: problemType("duplicate"),
      title: "Conflict",
      status: 409,
      errors: [{ path: "/name", message: "Taken." }],
    });
    expect(isProblem(problem, "stale-version")).toBe(false);
    expect(isProblem(undefined, "duplicate")).toBe(false);
    if (!isProblem(problem, "duplicate")) throw new Error("Expected a duplicate");
    expect(problem.errors[0]?.path).toBe("/name");
  });
});
