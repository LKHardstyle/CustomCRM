import cookie from "@fastify/cookie";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { afterEach, describe, expect, it } from "vitest";
import { registerGuard } from "../src/auth/guard.ts";
import { createSessions } from "../src/auth/sessions.ts";
import { createDb, type Db } from "../src/db/database.ts";

describe("route access declarations", () => {
  // Never queried: the app must refuse to start before any request.
  let db: Db | undefined;
  afterEach(async () => {
    await db?.destroy();
  });

  async function start(config: object): Promise<void> {
    db = createDb("postgres://nobody:nothing@127.0.0.1:1/none");
    const app = Fastify();
    // As in the app: the guard declares its problems' response schemas in Zod.
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(cookie);
    registerGuard(app, createSessions({ db, clock: () => new Date() }));
    app.get("/api/thing", { config }, () => "thing");
    await app.ready();
    await app.close();
  }

  it("refuses to start when a route doesn't declare who may call it", async () => {
    await expect(start({})).rejects.toThrow("Route GET /api/thing must declare its access");
  });

  it("starts when every route declares it", async () => {
    await expect(start({ access: "member" })).resolves.toBeUndefined();
  });
});
