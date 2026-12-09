import type { z } from "zod";
import { isProblem } from "@customcrm/shared";
import { ApiError } from "./api.ts";

export type FieldErrors = Partial<Record<string, string>>;

export interface FormFailure {
  fields: FieldErrors;
  message: string | undefined;
}

/** Validates with the same schema the server uses, so most mistakes never leave the browser. */
export function validate<T extends z.ZodType>(
  schema: T,
  values: unknown,
): { ok: true; data: z.input<T> } | { ok: false; failure: FormFailure } {
  const result = schema.safeParse(values);
  if (result.success) return { ok: true, data: values as z.input<T> };
  const fields: FieldErrors = {};
  for (const issue of result.error.issues) {
    const key = String(issue.path[0] ?? "");
    fields[key] ??= issue.message;
  }
  return { ok: false, failure: { fields, message: undefined } };
}

/**
 * Turns any thrown error into something a form can show. A problem about fields is shown at
 * those fields; anything else gets one message, generic for unknown errors.
 */
export function toFailure(error: unknown): FormFailure {
  if (error instanceof ApiError) {
    const fields: FieldErrors = {};
    const problem = error.problem;
    const items =
      isProblem(problem, "invalid-request") || isProblem(problem, "duplicate")
        ? problem.errors
        : [];
    for (const item of items) {
      const key = item.path.replace(/^\//, "").split("/")[0] ?? "";
      if (key !== "") fields[key] ??= item.message;
    }
    const atFields = Object.keys(fields).length > 0;
    return { fields, message: atFields ? undefined : error.message };
  }
  return { fields: {}, message: "Something went wrong. Please try again." };
}

/** One message for an action that has no form fields to mark, or nothing if it didn't fail. */
export function failureMessage(error: unknown): string | undefined {
  if (error === null || error === undefined) return undefined;
  const failure = toFailure(error);
  return failure.message ?? Object.values(failure.fields)[0];
}
