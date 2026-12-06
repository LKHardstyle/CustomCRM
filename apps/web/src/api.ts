import { healthSchema, type Health } from "@customcrm/shared";

/** Every response is validated against the shared schema; the client never trusts shapes blindly. */
export async function fetchHealth(signal?: AbortSignal): Promise<Health> {
  const res = await fetch("/api/health/ready", {
    headers: { accept: "application/json" },
    credentials: "same-origin",
    ...(signal === undefined ? {} : { signal }),
  });
  return healthSchema.parse(await res.json());
}
