import {
  companySchema,
  searchDropdownSchema,
  type Company,
  type SearchShortcut,
} from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * Stage and Relationship shortcuts (#103): typing the name of a Stage or a Relationship offers it
 * at the top of the dropdown, with a count.
 */
describe.runIf(url)("Search shortcuts", () => {
  const t = interactionsBed(url ?? "");
  const { call, asAdmin } = t;
  const { product, stages, opened, lost } = dealHelpers(t);

  async function shortcuts(q: string): Promise<SearchShortcut[]> {
    const res = await call("GET", `/search?${new URLSearchParams({ q }).toString()}`);
    expect(res.statusCode).toBe(200);
    return searchDropdownSchema.parse(res.json()).shortcuts;
  }

  async function company(name: string): Promise<Company> {
    // Owned by Ada, so that she may lose its Deals.
    const res = await asAdmin("/companies", { name, ownerIds: [t.ada.id] });
    expect(res.statusCode).toBe(201);
    return companySchema.parse(res.json());
  }

  async function archiveCompany(id: string): Promise<void> {
    const current = companySchema.parse((await call("GET", `/companies/${id}`)).json());
    const res = await asAdmin(`/companies/${id}/archive`, { version: current.version });
    expect(res.statusCode).toBe(204);
  }

  /** Opens a Deal at the Company in the Stage. */
  async function dealIn(companyId: string, stageId: string, title = "Licences") {
    const licence = await product(`Licence ${crypto.randomUUID()}`, 1_000);
    return opened(companyId, {
      title,
      expectedCloseDate: "2027-01-31",
      stageId,
      lines: [{ productId: licence.id, quantity: 1 }],
    });
  }

  async function stageNamed(name: string) {
    const stage = (await stages()).find((s) => s.name === name);
    if (stage === undefined) throw new Error(`No Stage ${name}`);
    return stage;
  }

  describe("Stages", () => {
    it("offers a Stage by its name, counting its open Deals at active Companies", async () => {
      const proposal = await stageNamed("Proposal");
      const qualified = await stageNamed("Qualified");
      const initech = await company("Initech");
      const globex = await company("Globex");
      const umbrella = await company("Umbrella");
      await dealIn(initech.id, proposal.id);
      await dealIn(globex.id, proposal.id);
      const gone = await dealIn(globex.id, proposal.id, "Gone");
      await lost(gone.id, { version: gone.version });
      await dealIn(umbrella.id, proposal.id);
      await archiveCompany(umbrella.id);
      await dealIn(initech.id, qualified.id);

      expect(await shortcuts("proposal")).toEqual([
        { kind: "stage", id: proposal.id, name: "Proposal", count: 2 },
      ]);
    });

    it("ranks a Stage's name starting with the query before a typo match", async () => {
      // "prop" starts "Proposal"; it is close enough to "Prospect" to match as a typo, as it would
      // in a record's name.
      expect((await shortcuts("prop")).map((s) => s.name)).toEqual(["Proposal", "Prospect"]);
    });

    it("follows a Stage's rename, and offers a new Stage with no open Deals with 0", async () => {
      const proposal = await stageNamed("Proposal");
      const initech = await company("Initech");
      await dealIn(initech.id, proposal.id);
      const renamed = await asAdmin(
        `/stages/${proposal.id}`,
        { version: proposal.version, name: "Angebot" },
        "PATCH",
      );
      expect(renamed.statusCode).toBe(200);
      const added = await asAdmin("/stages", { name: "Angebotsprüfung" });
      expect(added.statusCode).toBe(201);
      const review = await stageNamed("Angebotsprüfung");

      expect(await shortcuts("proposal")).toEqual([]);
      expect(await shortcuts("angebot")).toEqual([
        { kind: "stage", id: proposal.id, name: "Angebot", count: 1 },
        { kind: "stage", id: review.id, name: "Angebotsprüfung", count: 0 },
      ]);
      // Folded as a record's name is: "pruefung" and "prufung" find "prüfung".
      expect((await shortcuts("Angebotspruefung")).map((s) => s.name)).toEqual(["Angebotsprüfung"]);
    });

    it("lists equally good Stages in the Stages' order, following a reorder", async () => {
      await asAdmin("/stages", { name: "Closing" });
      await asAdmin("/stages", { name: "Closed review" });
      expect((await shortcuts("clos")).map((s) => s.name)).toEqual(["Closing", "Closed review"]);

      const review = await stageNamed("Closed review");
      const moved = await asAdmin(
        `/stages/${review.id}`,
        { version: review.version, position: 1 },
        "PATCH",
      );
      expect(moved.statusCode).toBe(200);
      expect((await shortcuts("clos")).map((s) => s.name)).toEqual(["Closed review", "Closing"]);
    });
  });

  describe("Relationships", () => {
    it("offers a Relationship by its name, counting its active Companies", async () => {
      const initech = await company("Initech");
      const globex = await company("Globex");
      const umbrella = await company("Umbrella");
      const hooli = await company("Hooli");
      await t.setByHand(initech.id, ["prospect"]);
      await t.setByHand(globex.id, ["prospect", "partner"]);
      await t.setByHand(umbrella.id, ["prospect"]);
      await t.setByHand(hooli.id, ["customer"]);
      await archiveCompany(umbrella.id);

      expect(await shortcuts("prosp")).toEqual([
        { kind: "relationship", relationship: "prospect", name: "Prospect", count: 2 },
      ]);
    });

    it("matches every word of a Relationship's name, as a record's name", async () => {
      expect(await shortcuts("form cust")).toEqual([
        {
          kind: "relationship",
          relationship: "former-customer",
          name: "Former customer",
          count: 0,
        },
      ]);
      // "Former" starts both former Relationships; "customer" starts both customer ones.
      expect((await shortcuts("former")).map((s) => s.name)).toEqual([
        "Former customer",
        "Former supplier",
      ]);
      expect((await shortcuts("customer")).map((s) => s.name)).toEqual([
        "Customer",
        "Former customer",
      ]);
      // No infix: "ust" starts no word, and is too short to match as a typo.
      expect(await shortcuts("ust")).toEqual([]);
    });
  });
});
