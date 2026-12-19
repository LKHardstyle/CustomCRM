import { searchDropdownSchema, type SearchDropdown, type SearchResult } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { followUpHelpers } from "./follow-ups-bed.ts";
import { interactionsBed } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/** Search finds Follow-ups by words in their description (#99). */
describe.runIf(url)("Searching Follow-ups", () => {
  const t = interactionsBed(url ?? "");
  const { call } = t;
  const { edited, planned } = followUpHelpers(t);

  async function search(q: string): Promise<SearchDropdown> {
    const res = await call("GET", `/search?${new URLSearchParams({ q }).toString()}`);
    expect(res.statusCode, res.body).toBe(200);
    return searchDropdownSchema.parse(res.json());
  }

  /** The Follow-ups a query finds, in the order the dropdown shows them. */
  async function followUpsFound(q: string): Promise<SearchResult[]> {
    const { groups } = await search(q);
    return groups.find((group) => group.kind === "follow-up")?.results ?? [];
  }

  const titlesFound = async (q: string): Promise<string[]> =>
    (await followUpsFound(q)).map((result) => result.title);

  it("finds a Follow-up by a word starting a word of its description", async () => {
    const initech = await t.createCompany("Initech");
    const followUp = await planned(initech.id, {
      description: "Send the Angebot for the Müller printers",
      dueDate: "2026-12-10",
    });
    expect(await followUpsFound("angeb mull")).toEqual([
      {
        kind: "follow-up",
        id: followUp.id,
        title: "Send the Angebot for the Müller printers",
        company: { id: initech.id, name: "Initech" },
        state: null,
        dueDate: "2026-12-10",
      },
    ]);
  });

  it("never finds one by a typo or by the middle of a word", async () => {
    const initech = await t.createCompany("Initech");
    await planned(initech.id, { description: "Send the Angebot", dueDate: "2026-12-10" });
    expect(await titlesFound("Angebit")).toEqual([]);
    expect(await titlesFound("gebot")).toEqual([]);
    expect(await titlesFound("Angebot")).toEqual(["Send the Angebot"]);
  });

  it("finds it by its own text only, not by its Company's name", async () => {
    const initech = await t.createCompany("Initech");
    await planned(initech.id, { description: "Call Maria", dueDate: "2026-12-10" });
    expect(await titlesFound("initech")).toEqual([]);
  });

  describe("ranking", () => {
    it("puts the nearest due day first", async () => {
      const initech = await t.createCompany("Initech");
      await planned(initech.id, { description: "Quote A", dueDate: "2027-03-01" });
      await planned(initech.id, { description: "Quote B", dueDate: "2026-12-09" });
      await planned(initech.id, { description: "Quote C", dueDate: "2027-01-15" });
      expect(await titlesFound("quote")).toEqual(["Quote B", "Quote C", "Quote A"]);
    });

    it("marks Done ones Done, below open ones, as soon as they are marked or undone", async () => {
      const initech = await t.createCompany("Initech");
      const soon = await planned(initech.id, { description: "Quote soon", dueDate: "2026-12-09" });
      await planned(initech.id, { description: "Quote later", dueDate: "2027-01-15" });

      const done = await edited(soon.id, { done: true, version: soon.version });
      expect((await followUpsFound("quote")).map((result) => [result.title, result.state])).toEqual(
        [
          ["Quote later", null],
          ["Quote soon", "done"],
        ],
      );

      await edited(soon.id, { done: false, version: done.version });
      expect((await followUpsFound("quote")).map((result) => [result.title, result.state])).toEqual(
        [
          ["Quote soon", null],
          ["Quote later", null],
        ],
      );
    });

    it("shows the 3 nearest with the number of all that match", async () => {
      const initech = await t.createCompany("Initech");
      for (const day of ["13", "12", "11", "10"]) {
        await planned(initech.id, { description: `Quote ${day}`, dueDate: `2026-12-${day}` });
      }
      const { groups } = await search("quote");
      expect(groups.map((group) => [group.kind, group.total, group.results.length])).toEqual([
        ["follow-up", 4, 3],
      ]);
      expect(await titlesFound("quote")).toEqual(["Quote 10", "Quote 11", "Quote 12"]);
    });

    it("comes after Companies in the dropdown", async () => {
      const initech = await t.createCompany("Quotient");
      await planned(initech.id, { description: "Quote", dueDate: "2026-12-10" });
      expect((await search("quot")).groups.map((group) => group.kind)).toEqual([
        "company",
        "follow-up",
      ]);
    });
  });

  describe("staying current", () => {
    it("finds an edited Follow-up by its new description only", async () => {
      const initech = await t.createCompany("Initech");
      const followUp = await planned(initech.id, {
        description: "Call Maria",
        dueDate: "2026-12-10",
      });
      await edited(followUp.id, { description: "Email Peter", version: followUp.version });
      expect(await titlesFound("maria")).toEqual([]);
      expect(await titlesFound("peter")).toEqual(["Email Peter"]);
    });

    it("follows a changed due day", async () => {
      const initech = await t.createCompany("Initech");
      const first = await planned(initech.id, { description: "Quote A", dueDate: "2026-12-10" });
      await planned(initech.id, { description: "Quote B", dueDate: "2026-12-20" });
      await edited(first.id, { dueDate: "2027-01-01", version: first.version });
      expect(await titlesFound("quote")).toEqual(["Quote B", "Quote A"]);
    });

    it("never finds an archived Follow-up, and finds it again once restored", async () => {
      const initech = await t.createCompany("Initech");
      const followUp = await planned(initech.id, {
        description: "Call Maria",
        dueDate: "2026-12-10",
      });
      const archived = await t.asAdmin(`/follow-ups/${followUp.id}/archive`, { version: 1 });
      expect(archived.statusCode).toBe(204);
      expect(await titlesFound("maria")).toEqual([]);

      const restored = await t.asAdmin(`/follow-ups/${followUp.id}/restore`, { version: 2 });
      expect(restored.statusCode).toBe(200);
      expect(await titlesFound("maria")).toEqual(["Call Maria"]);
    });

    it("follows its Company being archived and restored", async () => {
      const initech = await t.createCompany("Initech");
      await planned(initech.id, { description: "Call Maria", dueDate: "2026-12-10" });
      const archived = await t.asAdmin(`/companies/${initech.id}/archive`, {
        version: initech.version,
      });
      expect(archived.statusCode).toBe(204);
      expect(await titlesFound("maria")).toEqual([]);

      const restored = await t.asAdmin(`/companies/${initech.id}/restore`, {
        version: initech.version + 1,
      });
      expect(restored.statusCode).toBe(200);
      expect(await titlesFound("maria")).toEqual(["Call Maria"]);
    });
  });
});
