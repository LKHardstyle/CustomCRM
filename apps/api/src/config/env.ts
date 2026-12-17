import { z } from "zod";

/** An explicit on/off switch: only "true" and "false" are accepted, so a typo never guesses. */
const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

/** An optional setting; an empty value (as in `NAME=` in .env) counts as not set. */
function optional<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => (value === "" ? undefined : value), schema.optional());
}

/** Sign-in through Entra ID (ADR 0002). Either all of these are set, or none. */
const entraFields = {
  /** The tenant's OpenID configuration URL (…/v2.0/.well-known/openid-configuration). */
  ENTRA_DISCOVERY_URL: optional(z.url({ protocol: /^https$/ })),
  ENTRA_CLIENT_ID: optional(z.string().min(1)),
  ENTRA_CLIENT_SECRET: optional(z.string().min(1)),
  /** This CRM's callback (…/api/auth/callback), exactly as registered in Entra. */
  ENTRA_REDIRECT_URL: optional(z.url({ protocol: /^https?$/ })),
  /** Object ID of the Entra group whose members may use the CRM. */
  ENTRA_CRM_GROUP_ID: optional(z.uuid()),
  /** Object ID of the Entra group whose members (also in the CRM group) are Admins. */
  ENTRA_ADMIN_GROUP_ID: optional(z.uuid()),
  /** Encrypts refresh tokens and the sign-in cookie. Long and random; changing it ends sign-ins in progress. */
  SESSION_SECRET: optional(z.string().min(32)),
};
const ENTRA_NAMES = Object.keys(entraFields) as (keyof typeof entraFields)[];

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]),
    HOST: z.string().min(1).default("127.0.0.1"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    /**
     * The one currency the whole CRM uses, as an ISO 4217 code. Prices are stored as integers in
     * its minor unit, so changing it later doesn't convert any price.
     */
    CURRENCY: z
      .string()
      .default("EUR")
      .refine((code) => Intl.supportedValuesOf("currency").includes(code), {
        message: "Must be an ISO 4217 currency code, such as EUR",
      }),
    /** Lets anyone sign in as any fake User and Role. Development and tests only. */
    DEV_SIGN_IN: flag,
    ...entraFields,
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && env.DEV_SIGN_IN) {
      ctx.addIssue({
        code: "custom",
        path: ["DEV_SIGN_IN"],
        message: "The development sign-in must never be switched on in production",
      });
    }

    // In production every Entra setting is required; elsewhere, all or none.
    const missing = ENTRA_NAMES.filter((name) => env[name] === undefined);
    const partial = missing.length > 0 && missing.length < ENTRA_NAMES.length;
    if (env.NODE_ENV === "production" || partial) {
      for (const name of missing) {
        ctx.addIssue({ code: "custom", path: [name], message: "Required for Entra sign-in" });
      }
    }

    if (
      env.NODE_ENV === "production" &&
      env.ENTRA_REDIRECT_URL !== undefined &&
      !env.ENTRA_REDIRECT_URL.startsWith("https://")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["ENTRA_REDIRECT_URL"],
        message: "Must use HTTPS in production",
      });
    }
    if (
      env.ENTRA_CRM_GROUP_ID !== undefined &&
      env.ENTRA_CRM_GROUP_ID.toLowerCase() === env.ENTRA_ADMIN_GROUP_ID?.toLowerCase()
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["ENTRA_ADMIN_GROUP_ID"],
        message: "Must differ from the CRM group",
      });
    }
  })
  .transform(
    ({
      ENTRA_DISCOVERY_URL,
      ENTRA_CLIENT_ID,
      ENTRA_CLIENT_SECRET,
      ENTRA_REDIRECT_URL,
      ENTRA_CRM_GROUP_ID,
      ENTRA_ADMIN_GROUP_ID,
      SESSION_SECRET,
      ...rest
    }) => ({
      ...rest,
      /** Set when sign-in through Entra is configured (always, in production). */
      ENTRA:
        ENTRA_DISCOVERY_URL === undefined ||
        ENTRA_CLIENT_ID === undefined ||
        ENTRA_CLIENT_SECRET === undefined ||
        ENTRA_REDIRECT_URL === undefined ||
        ENTRA_CRM_GROUP_ID === undefined ||
        ENTRA_ADMIN_GROUP_ID === undefined ||
        SESSION_SECRET === undefined
          ? undefined
          : {
              discoveryUrl: ENTRA_DISCOVERY_URL,
              clientId: ENTRA_CLIENT_ID,
              clientSecret: ENTRA_CLIENT_SECRET,
              redirectUrl: ENTRA_REDIRECT_URL,
              crmGroupId: ENTRA_CRM_GROUP_ID.toLowerCase(),
              adminGroupId: ENTRA_ADMIN_GROUP_ID.toLowerCase(),
              sessionSecret: SESSION_SECRET,
            },
    }),
  );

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
