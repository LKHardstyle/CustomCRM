import { z } from "zod";

/**
 * RFC 9457 "Problem Details for HTTP APIs".
 * Every non-2xx API response uses this shape so the client can handle errors uniformly.
 */
export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int().min(400).max(599),
  detail: z.string().optional(),
  instance: z.string().optional(),
  /** Field-level validation errors, present on 400 responses. */
  errors: z
    .array(
      z.object({
        path: z.string(),
        message: z.string(),
      }),
    )
    .optional(),
});

export type Problem = z.infer<typeof problemSchema>;
