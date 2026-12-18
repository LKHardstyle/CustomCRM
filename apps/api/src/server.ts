import { createEntraOidcConnection } from "./auth/entra-oidc.ts";
import { loadEnv } from "./config/env.ts";
import { endDueContracts, scheduleSweep } from "./contracts/sweep.ts";
import { createDb } from "./db/database.ts";
import { buildApp } from "./http/app.ts";

const env = loadEnv();
const db = createDb(env.DATABASE_URL);
const entra =
  env.ENTRA === undefined
    ? undefined
    : {
        connection: createEntraOidcConnection({
          discoveryUrl: env.ENTRA.discoveryUrl,
          clientId: env.ENTRA.clientId,
          clientSecret: env.ENTRA.clientSecret,
          redirectUrl: env.ENTRA.redirectUrl,
          groupIds: [env.ENTRA.crmGroupId, env.ENTRA.adminGroupId],
        }),
        crmGroupId: env.ENTRA.crmGroupId,
        adminGroupId: env.ENTRA.adminGroupId,
        sessionSecret: env.ENTRA.sessionSecret,
      };
const app = await buildApp({ env, db, entra, currency: env.CURRENCY });

// Stops the expiry sweep, once it has started.
let stopSweep = (): void => undefined;
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, "Shutting down");
  try {
    stopSweep();
    await app.close();
    await db.destroy();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, "Error during shutdown");
    process.exit(1);
  }
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ host: env.HOST, port: env.PORT });
// The expiry sweep: at startup, then hourly.
stopSweep = scheduleSweep(() => endDueContracts(db, new Date()), app.log);
