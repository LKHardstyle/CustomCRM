import { z } from "zod";

/** An explicit on/off switch: only "true" and "false" are accepted, so a typo never guesses. */
const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]),
    HOST: z.string().min(1).default("127.0.0.1"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    /** Lets anyone sign in as any fake User and Role. Development and tests only. */
    DEV_SIGN_IN: flag,
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && env.DEV_SIGN_IN) {
      ctx.addIssue({
        code: "custom",
        path: ["DEV_SIGN_IN"],
        message: "The development sign-in must never be switched on in production",
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

/**
 * Parses and validates configuration once at startup.
 * The process refuses to start on invalid configuration instead of failing later at runtime.
 * Error messages name the offending variables but never echo their values (they may be secrets).
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new Error(`Invalid environment configuration: ${fields}`);
  }
  return result.data;
}
