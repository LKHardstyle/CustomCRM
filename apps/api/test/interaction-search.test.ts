import {
  searchDropdownSchema,
  type ContactPerson,
  type SearchDropdown,
  type SearchResult,
} from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { interactionsBed, MINUTE, NOW } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/** A moment `minutes` before the server's clock. */
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * MINUTE).toISOString();

/** Search finds Interactions by words in their summary (#98, docs/domain/search.md). */
describe.runIf(url)("Searching Interactions", () => {
  const t = interactionsBed(url ?? "");
  const { call, createCompany, createContactPerson, logBody, logged } = t;

  async function search(q: string): Promise<SearchDropdown> {
    const res = await call("GET", `/search?${new URLSearchParams({ q }).toString()}`);
    expect(res.statusCode).toBe(200);
    return searchDropdownSchema.parse(res.json());
  }

  /** The Interactions a query finds, in the order the dropdown shows them. */
  async function interactionsFound(q: string): Promise<SearchResult[]> {
    const { groups } = await search(q);
    return groups.find((group) => group.kind === "interaction")?.results ?? [];
  }

  /** The ids of the Interactions a query finds, in order. */
  async function idsFound(q: string): Promise<string[]> {
    return (await interactionsFound(q)).map((result) => result.id);
  }

  /** Globex with Maria, and an Interaction with her with this summary. */
  async function withSummary(
    summary: string | undefined,
    extra: object = {},
  ): Promise<{ globexId: string; maria: ContactPerson; id: string }> {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const interaction = await logged(
      globex.id,
      logBody(maria, { ...(summary === undefined ? {} : { summary }), ...extra }),
    );
    return { globexId: globex.id, maria, id: interaction.id };
  }

  describe("matching", () => {
    it("finds an Interaction by a word starting a word of its summary", async () => {
      const { id } = await withSummary("Initech asked for a new Angebot for the licences.");
      for (const q of ["angebot", "ANGEB", "new licen", "Initech asked"]) {
        expect(await idsFound(q)).toEqual([id]);
      }
    });

    it("finds nothing by a typo, by the inside of a word, or by a word not in it", async () => {
      await withSummary("Initech asked for a new Angebot.");
      for (const q of ["Initek", "tech", "gebot", "angebot price"]) {
        expect(await idsFound(q)).toEqual([]);
      }
    });

    it("folds case, accents and umlaut spellings", async () => {
      const { id } = await withSummary("Herr Müller wants the Straße closed.");
      for (const q of ["mueller", "muller", "MÜLL", "strasse"]) {
        expect(await idsFound(q)).toEqual([id]);
      }
    });

    it("never finds an Interaction without a summary", async () => {
      await withSummary(undefined);
      // Its Company, Contact person and User are not its text.
      for (const q of ["globex", "maria", "ada", "call"]) {
        expect(await idsFound(q)).toEqual([]);
      }
    });

    it("is not found by its Company's name, nor its Company by its summary", async () => {
      await withSummary("Talked about prices.");
      expect((await search("globex")).groups.map((group) => group.kind)).toEqual(["company"]);
      expect((await search("prices")).groups.map((group) => group.kind)).toEqual(["interaction"]);
    });
  });

  describe("results", () => {
    it("show kind, direction, date, Company, Contact persons and the matched part", async () => {
      const globex = await createCompany("Globex");
      const maria = await createContactPerson(globex.id, "Maria", "Schmidt");
      const anna = await createContactPerson(globex.id, "Anna", "Bauer");
      const happenedAt = ago(90);
      const interaction = await logged(globex.id, {
        ...logBody(maria, { kind: "meeting", direction: "incoming", happenedAt }),
        contactPersonIds: [maria.id, anna.id],
        summary: "Short meeting about the quote.",
      });

      expect(await interactionsFound("quote")).toEqual([
        {
          kind: "interaction",
          id: interaction.id,
          title: "Short meeting about the quote.",
          company: { id: globex.id, name: "Globex" },
          state: null,
          interactionKind: "meeting",
          direction: "incoming",
          happenedAt,
          contactPersons: [
            { id: anna.id, firstName: "Anna", lastName: "Bauer" },
            { id: maria.id, firstName: "Maria", lastName: "Schmidt" },
          ],
        },
      ]);
    });

    it("cut a long summary around the first matched word, between words", async () => {
      const before = "We went through the whole list of open points from last week again, ";
      const after =
        "then agreed to send the updated Angebot by Friday, with the new prices for the licences " +
        "and the support contract, and to call again on Monday to hear what they think of it.";
      await withSummary(`${before}\n\n${after}`);

      const [result] = await interactionsFound("angebot");
      expect(result?.title).toBe(
        // At most 40 characters before the match, starting at a word.
        "…then agreed to send the updated Angebot by Friday, with the new prices for the " +
          "licences and the support contract, and to call again on Monday to hear what…",
      );
      expect(Array.from(result?.title ?? "").length).toBeLessThanOrEqual(160);
    });

    it("start at the summary's beginning when the match is near it", async () => {
      await withSummary("Angebot sent.\nThey will call back.");
      const [result] = await interactionsFound("angebot");
      expect(result?.title).toBe("Angebot sent. They will call back.");
    });
  });

  describe("ranking", () => {
    it("puts newer Interactions first among equal matches", async () => {
      const globex = await createCompany();
      const maria = await createContactPerson(globex.id);
      const older = await logged(
        globex.id,
        logBody(maria, { happenedAt: ago(300), summary: "Quote A" }),
      );
      const newest = await logged(
        globex.id,
        logBody(maria, { happenedAt: ago(10), summary: "Quote B" }),
      );
      const middle = await logged(
        globex.id,
        logBody(maria, { happenedAt: ago(100), summary: "Quote C" }),
      );
      expect(await idsFound("quote")).toEqual([newest.id, middle.id, older.id]);
    });
  });

  describe("staying current", () => {
    async function edited(id: string, body: object): Promise<void> {
      expect((await call("PATCH", `/interactions/${id}`, body)).statusCode).toBe(200);
    }

    async function asAdmin(path: string, body: object, status: number): Promise<void> {
      expect((await t.asAdmin(path, body)).statusCode).toBe(status);
    }

    it("finds an Interaction by its edited summary, and not by its old one", async () => {
      const { id } = await withSummary("Asked for a quote.");
      await edited(id, { version: 1, summary: "Asked for a demo." });
      expect(await idsFound("quote")).toEqual([]);
      expect(await idsFound("demo")).toEqual([id]);
    });

    it("no longer finds one whose summary is removed, and finds one given a summary", async () => {
      const { globexId, maria, id } = await withSummary("Asked for a quote.");
      const without = await logged(globexId, logBody(maria));

      await edited(id, { version: 1, summary: null });
      await edited(without.id, { version: 1, summary: "Now with a quote." });

      expect(await idsFound("quote")).toEqual([without.id]);
    });

    it("orders by the edited moment", async () => {
      const { globexId, maria, id } = await withSummary("Quote one", { happenedAt: ago(10) });
      const other = await logged(
        globexId,
        logBody(maria, { happenedAt: ago(20), summary: "Quote two" }),
      );
      expect(await idsFound("quote")).toEqual([id, other.id]);

      await edited(id, { version: 1, happenedAt: ago(30) });
      expect(await idsFound("quote")).toEqual([other.id, id]);
    });

    it("drops an archived Interaction from the dropdown, and finds it again once restored", async () => {
      const { id } = await withSummary("Asked for a quote.");
      await asAdmin(`/interactions/${id}/archive`, { version: 1 }, 204);
      expect(await idsFound("quote")).toEqual([]);

      await asAdmin(`/interactions/${id}/restore`, { version: 2 }, 200);
      expect(await idsFound("quote")).toEqual([id]);
    });

    it("drops it along with its Company, and finds it again once the Company is restored", async () => {
      const { globexId, id } = await withSummary("Asked for a quote.");
      await asAdmin(`/companies/${globexId}/archive`, { version: 1 }, 204);
      expect(await idsFound("quote")).toEqual([]);

      await asAdmin(`/companies/${globexId}/restore`, { version: 2 }, 200);
      expect(await idsFound("quote")).toEqual([id]);
    });
  });
});
