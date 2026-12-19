import type { Company, ContactPerson } from "@customcrm/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/database.ts";
import { buildApp } from "../src/http/app.ts";
import { createMigratedSchema, resetDatabase, testDatabaseUrl } from "./db.ts";
import { ADA, CSRF, signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/**
 * Every search box matches the way Search does (#106, docs/domain/search.md#matching): the
 * Companies list, a Company's Contact persons, the Archived view and the Supplies list. Each keeps
 * its own filters, order and paging.
 */
describe.runIf(url)("Every search box matches like Search", () => {
  let app: FastifyInstance;
  let db: Db;
  let cleanup: () => Promise<void>;
  let cookies: Record<string, string>;

  beforeAll(async () => {
    ({ db, cleanup } = await createMigratedSchema(url ?? ""));
    app = await buildApp({ env: { LOG_LEVEL: "silent", NODE_ENV: "test", DEV_SIGN_IN: true }, db });
  });
  afterAll(async () => {
    await app.close();
    await cleanup();
  });
  beforeEach(async () => {
    await resetDatabase(db);
    // An Admin sees every archived record.
    cookies = await signIn(app, { ...ADA, role: "admin" });
  });

  function call(
    method: "GET" | "POST" | "PATCH",
    path: string,
    payload?: object,
  ): Promise<LightMyRequestResponse> {
    return app.inject({
      method,
      url: `/api${path}`,
      headers: CSRF,
      cookies,
      ...(payload === undefined ? {} : { payload }),
    });
  }

  async function createCompany(name: string, body: Record<string, unknown> = {}): Promise<Company> {
    const res = await call("POST", "/companies", { name, ...body });
    expect(res.statusCode).toBe(201);
    return res.json<Company>();
  }

  /** The names a list finds for this search, in the list's order, and its total. */
  async function found(
    path: string,
    search: string,
    name: (item: Record<string, unknown>) => unknown,
  ): Promise<{ names: unknown[]; total: number }> {
    const separator = path.includes("?") ? "&" : "?";
    const res = await call(
      "GET",
      `${path}${separator}${new URLSearchParams({ search }).toString()}`,
    );
    expect(res.statusCode).toBe(200);
    const page = res.json<{ items: Record<string, unknown>[]; total: number }>();
    return { names: page.items.map(name), total: page.total };
  }

  const companyName = (item: Record<string, unknown>): unknown => item["name"];

  describe("the Companies list", () => {
    it("finds by word prefix, folded, and by typo on the name", async () => {
      await createCompany("Müller Bau");
      await createCompany("Initech");
      await createCompany("Definitive Software");

      expect(await found("/companies", "Muller", companyName)).toEqual({
        names: ["Müller Bau"],
        total: 1,
      });
      expect(await found("/companies", "mueller bau", companyName)).toEqual({
        names: ["Müller Bau"],
        total: 1,
      });
      expect(await found("/companies", "Initek", companyName)).toEqual({
        names: ["Initech"],
        total: 1,
      });
      // A word must start with the query word, and every query word must match.
      expect(await found("/companies", "ini", companyName)).toEqual({
        names: ["Initech"],
        total: 1,
      });
      expect(await found("/companies", "muller xyz", companyName)).toEqual({ names: [], total: 0 });
    });

    it("keeps its own order, total and paging, not Search's ranking", async () => {
      // Search would rank "Initech" (the name is the query) first; the list stays alphabetical.
      await createCompany("Initrode Initech");
      await createCompany("Initech");
      await createCompany("Initech Labs");
      await createCompany("Globex", { city: "Initech City" });

      expect(await found("/companies?limit=2&offset=1", "initech", companyName)).toEqual({
        names: ["Initech", "Initech Labs"],
        total: 4,
      });
    });
  });

  describe("a Company's Contact persons", () => {
    async function createPerson(
      company: Company,
      firstName: string,
      lastName: string,
      body: Record<string, unknown> = {},
    ): Promise<ContactPerson> {
      const res = await call("POST", `/companies/${company.id}/contact-persons`, {
        firstName,
        lastName,
        ...body,
      });
      expect(res.statusCode).toBe(201);
      return res.json<ContactPerson>();
    }
    const personName = (item: Record<string, unknown>): unknown =>
      `${String(item["firstName"])} ${String(item["lastName"])}`;

    it("match like Search: either order, folded, by typo and by phone digits", async () => {
      const initech = await createCompany("Initech");
      const globex = await createCompany("Globex");
      await createPerson(initech, "Jürgen", "Müller", { phone: "+49 (30) 12-34" });
      await createPerson(initech, "Peter", "Gibbons", { email: "peter@initech.de" });
      await createPerson(initech, "Michael", "Bolton");
      // Of another Company: never listed here.
      await createPerson(globex, "Jurgen", "Muller");
      const path = `/companies/${initech.id}/contact-persons`;

      expect(await found(path, "Mueller Jurgen", personName)).toEqual({
        names: ["Jürgen Müller"],
        total: 1,
      });
      expect(await found(path, "Gibons", personName)).toEqual({
        names: ["Peter Gibbons"],
        total: 1,
      });
      expect(await found(path, "+49 30 1234", personName)).toEqual({
        names: ["Jürgen Müller"],
        total: 1,
      });
      expect(await found(path, "initech", personName)).toEqual({
        names: ["Peter Gibbons"],
        total: 1,
      });
      // Shorter than 4 letters, a query word must start a word: no typo, no substring.
      expect(await found(path, "olt", personName)).toEqual({ names: [], total: 0 });
    });
  });

  describe("the Archived view", () => {
    async function archive(path: string): Promise<void> {
      const res = await call("POST", `${path}/archive`, { version: 1 });
      expect(res.statusCode).toBe(204);
    }

    it("finds archived Companies and Contact persons like Search, and only archived ones", async () => {
      const muller = await createCompany("Müller Bau");
      const initech = await createCompany("Initech");
      await createCompany("Muller Active");
      await createCompany("Definitive Software").then((c) => archive(`/companies/${c.id}`));
      const person = await call("POST", `/companies/${initech.id}/contact-persons`, {
        firstName: "Jürgen",
        lastName: "Gibbons",
        phone: "+49 30 1234",
      });
      expect(person.statusCode).toBe(201);
      await archive(`/contact-persons/${person.json<ContactPerson>().id}`);
      await archive(`/companies/${muller.id}`);
      await archive(`/companies/${initech.id}`);

      expect(await found("/archived/companies", "Muller", companyName)).toEqual({
        names: ["Müller Bau"],
        total: 1,
      });
      expect(await found("/archived/companies", "Initek", companyName)).toEqual({
        names: ["Initech"],
        total: 1,
      });
      expect(await found("/archived/companies", "ini", companyName)).toEqual({
        names: ["Initech"],
        total: 1,
      });

      const personName = (item: Record<string, unknown>): unknown => item["lastName"];
      expect(await found("/archived/contact-persons", "gibons jurgen", personName)).toEqual({
        names: ["Gibbons"],
        total: 1,
      });
      expect(await found("/archived/contact-persons", "4930", personName)).toEqual({
        names: ["Gibbons"],
        total: 1,
      });
    });
  });

  describe("the Supplies list", () => {
    it("finds a Supply by any of its names like Search", async () => {
      // Owners and Admins add Supplies; an Admin needs no Company.
      const paper = await call("POST", "/supplies", { name: "Printer paper", unit: "box" });
      expect(paper.statusCode).toBe(201);
      const named = await call("PATCH", `/supplies/${paper.json<{ id: string }>().id}`, {
        version: 1,
        addNames: ["A4 Papier für Drucker"],
      });
      expect(named.statusCode).toBe(200);
      expect((await call("POST", "/supplies", { name: "Toner", unit: "piece" })).statusCode).toBe(
        201,
      );
      const supplyName = (item: Record<string, unknown>): unknown => item["name"];

      expect(await found("/supplies", "a4", supplyName)).toEqual({
        names: ["Printer paper"],
        total: 1,
      });
      expect(await found("/supplies", "fur druck", supplyName)).toEqual({
        names: ["Printer paper"],
        total: 1,
      });
      expect(await found("/supplies", "Tonner", supplyName)).toEqual({
        names: ["Toner"],
        total: 1,
      });
      expect(await found("/supplies", "ape", supplyName)).toEqual({ names: [], total: 0 });
    });
  });
});
