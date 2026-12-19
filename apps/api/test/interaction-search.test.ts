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
  });
});
