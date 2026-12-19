import {
  SEARCH_DROPDOWN_LIMIT,
  SEARCH_KINDS,
  SEARCH_SNIPPET_MAX,
  type InteractionDirection,
  type InteractionKind,
  type SearchDropdown,
  type SearchGroup,
  type SearchKind,
  type SearchQueryData,
  type SearchResult,
} from "@customcrm/shared";
import { sql, type RawBuilder } from "kysely";
import type { Db } from "../db/database.ts";

/**
 * Search (ADR 0008). The search table holds every searchable record's text, already folded; the
 * query is folded the same way (`search_fold`) and split into words the same way (`search_words`).
 *
 * A record matches when every query word starts a word of its text, or, for a query word of
 * `TYPO_MIN_LENGTH` letters or more, is close to a word of its name or title (`pg_trgm` word
 * similarity at its default threshold of 0.6).
 */
const TYPO_MIN_LENGTH = 4;

/** The query, folded, and its words. One row; every match condition reads it. */
function foldedQuery(q: string): RawBuilder<unknown> {
  return sql`
    select
      search_fold(${q}) as folded,
      array(
        select word from regexp_split_to_table(search_fold(${q}), '[^[:alnum:]]+') as word
        where word <> ''
      ) as words
  `;
}

/** Every query word starts a word of these words (a `tsvector`). */
function everyWordStarts(words: RawBuilder<unknown>): RawBuilder<boolean> {
  return sql<boolean>`not exists (
    select 1 from unnest(q.words) as word
    where not (${words} @@ (quote_literal(word) || ':*')::tsquery)
  )`;
}

/** This query word starts a word of the record, or is close enough to a word of its name. */
function wordMatches(word: RawBuilder<unknown>): RawBuilder<boolean> {
  return sql<boolean>`(
    s.words @@ (quote_literal(${word}) || ':*')::tsquery
    or (char_length(${word}) >= ${TYPO_MIN_LENGTH} and ${word} operator(public.<%) s.name_text)
  )`;
}

/**
 * Every query word matches. The first word is also checked on its own: the same condition, but one
 * Postgres answers from the search table's two GIN indexes before checking every word row by row.
 */
const matches = sql<boolean>`cardinality(q.words) > 0
  and ${wordMatches(sql`q.words[1]`)}
  and not exists (
    select 1 from unnest(q.words) as word where not ${wordMatches(sql`word`)}
  )`;

/**
 * How well a match matches, best first: 1 its name is the query, 2 its name starts with the query,
 * 3 every query word starts a word of its name, 4 the other text matches too, 5 only by typo.
 */
const tier = sql<number>`case
  when s.name_text = q.folded then 1
  when starts_with(s.name_text, q.folded) then 2
  when ${everyWordStarts(sql`search_words(s.name_text)`)} then 3
  when ${everyWordStarts(sql`s.words`)} then 4
  else 5
end`;

interface Ranked {
  kind: SearchKind;
  id: string;
  total: number;
}

/**
 * Each kind's best matches, ranked: by tier, open before finished, then Interactions newest first,
 * then by name.
 */
async function bestMatches(db: Db, q: string, perKind: number): Promise<Ranked[]> {
  const { rows } = await sql<Ranked>`
    with q as (${foldedQuery(q)}),
    matched as (
      select s.kind, s.record_id, s.finished, s.name_text, s.happened_at, ${tier} as tier
      from search_entries s cross join q
      where not s.archived and ${matches}
    ),
    ranked as (
      select
        kind,
        record_id,
        row_number() over (
          partition by kind
          order by tier, finished, happened_at desc nulls last, name_text, record_id
        ) as position,
        count(*) over (partition by kind) as total
      from matched
    )
    select kind, record_id as id, total::int as total
    from ranked
    where position <= ${perKind}
    order by kind, position
  `.execute(db);
  return rows;
}

/**
 * What each kind's results show, read from the records themselves for the given ids. The search
 * table holds only folded text, never what is shown.
 */
const loaders: Record<
  SearchKind,
  (db: Db, ids: string[], q: string) => Promise<SearchResult[]>
> = {
  company: async (db, ids) => {
    const rows = await db
      .selectFrom("companies")
      .select(["id", "name", "archived_at"])
      .where("id", "in", ids)
      .execute();
    return rows.map((row) => ({
      kind: "company",
      id: row.id,
      title: row.name,
      company: null,
      state: row.archived_at === null ? null : "archived",
    }));
  },
  interaction: async (db, ids, q) => {
    const { rows } = await sql<InteractionRow>`
      with q as (${foldedQuery(q)})
      select
        i.id, i.kind, i.direction, i.happened_at, i.summary, i.archived_at,
        c.id as company_id, c.name as company_name,
        ${firstMatchedWord(sql`i.summary`)} as matched_word
      from interactions i
      join companies c on c.id = i.company_id
      cross join q
      where i.id = any(${ids}::uuid[])
    `.execute(db);
    const contactPersons = await db
      .selectFrom("interaction_contact_persons as icp")
      .innerJoin("contact_persons as cp", "cp.id", "icp.contact_person_id")
      .select(["icp.interaction_id", "cp.id", "cp.first_name", "cp.last_name"])
      .where("icp.interaction_id", "in", ids)
      .orderBy(sql`lower(cp.last_name)`)
      .orderBy(sql`lower(cp.first_name)`)
      .orderBy("cp.id")
      .execute();
    return rows.map((row) => ({
      kind: "interaction",
      id: row.id,
      title: snippet(row.summary ?? "", row.matched_word ?? 1),
      company: { id: row.company_id, name: row.company_name },
      state: row.archived_at === null ? null : "archived",
      interactionKind: row.kind,
      direction: row.direction,
      happenedAt: row.happened_at.toISOString(),
      contactPersons: contactPersons
        .filter((cp) => cp.interaction_id === row.id)
        .map((cp) => ({ id: cp.id, firstName: cp.first_name, lastName: cp.last_name })),
    }));
  },
};

interface InteractionRow {
  id: string;
  kind: InteractionKind;
  direction: InteractionDirection;
  happened_at: Date;
  summary: string | null;
  archived_at: Date | null;
  company_id: string;
  company_name: string;
  /** Where the first word the query matched starts, counted in characters from 1. */
  matched_word: number | null;
}

/** A word of the text, as Search splits text into words: a run of letters and digits. */
const WORD = "[[:alnum:]]+";

/**
 * Where in this text the first word starts that a query word starts, counted in characters from 1;
 * null if none does. Each word of the text is folded as the search table folds it.
 */
function firstMatchedWord(text: RawBuilder<unknown>): RawBuilder<number | null> {
  return sql<number | null>`(
    select regexp_instr(${text}, ${WORD}, 1, w.position::int)
    from regexp_matches(${text}, ${WORD}, 'g') with ordinality as w(word, position)
    where exists (
      select 1 from unnest(q.words) as query_word
      where starts_with(search_fold(w.word[1]), query_word)
    )
    order by w.position
    limit 1
  )`;
}

/** How much of the text before the matched word a snippet keeps, in characters. */
const SNIPPET_LEAD = 40;

/**
 * The part of a text around the word starting at `at` (in characters, from 1), at most
 * `SEARCH_SNIPPET_MAX` characters, cut between words where it can, with "…" where it is cut, and
 * with line breaks and runs of spaces shown as one space.
 */
function snippet(text: string, at: number): string {
  // Postgres counts characters; JavaScript strings count UTF-16 code units.
  const chars = Array.from(text);
  const word = Math.min(Math.max(at - 1, 0), chars.length);
  const isSpace = (index: number): boolean => /\s/.test(chars[index] ?? " ");

  let start = Math.max(0, word - SNIPPET_LEAD);
  if (start > 0) {
    // Start at a word, not inside one.
    while (start < word && !isSpace(start - 1)) start++;
  }
  const lead = start > 0 ? 1 : 0;
  let end = start + SEARCH_SNIPPET_MAX - lead;
  if (end < chars.length) {
    end -= 1; // room for the trailing "…"
    let cut = end;
    while (cut > word && !isSpace(cut)) cut--;
    if (cut > word) end = cut;
  } else {
    end = chars.length;
  }
  const body = chars.slice(start, end).join("").replace(/\s+/g, " ").trim();
  return `${lead === 1 ? "…" : ""}${body}${end < chars.length ? "…" : ""}`;
}

/** The dropdown: for each kind with matches, its total and its best few, in the fixed kind order. */
export async function searchDropdown(db: Db, query: SearchQueryData): Promise<SearchDropdown> {
  const ranked = new Map<SearchKind, Ranked[]>();
  for (const match of await bestMatches(db, query.q, SEARCH_DROPDOWN_LIMIT)) {
    ranked.set(match.kind, [...(ranked.get(match.kind) ?? []), match]);
  }
  const groups: SearchGroup[] = [];
  for (const kind of SEARCH_KINDS) {
    const best = ranked.get(kind) ?? [];
    const first = best[0];
    if (first === undefined) continue;
    const results = new Map(
      (
        await loaders[kind](
          db,
          best.map((match) => match.id),
          query.q,
        )
      ).map((r) => [r.id, r]),
    );
    groups.push({
      kind,
      total: first.total,
      results: best.flatMap((match) => results.get(match.id) ?? []),
    });
  }
  return { groups };
}
