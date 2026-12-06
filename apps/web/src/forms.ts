import type { z } from "zod";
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

/** Turns any thrown error into something a form can show. Unknown errors get a generic text. */
export function toFailure(error: unknown): FormFailure {
  if (error instanceof ApiError) {
    const fields: FieldErrors = {};
    for (const item of error.problem?.errors ?? []) {
      const key = item.path.replace(/^\//, "").split("/")[0] ?? "";
      fields[key] ??= item.message;
    }
    return { fields, message: error.message };
  }
  return { fields: {}, message: "Something went wrong. Please try again." };
}
