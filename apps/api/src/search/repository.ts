import {
  SEARCH_DROPDOWN_LIMIT,
  SEARCH_KINDS,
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

/**
 * The query, folded, its words, and its digits if it has no letters and so may be a phone number.
 * One row; every match condition reads it.
 */
function foldedQuery(q: string): RawBuilder<unknown> {
  return sql`
    select
      search_fold(${q}) as folded,
      array(
        select word from regexp_split_to_table(search_fold(${q}), '[^[:alnum:]]+') as word
        where word <> ''
      ) as words,
      case when search_fold(${q}) ~ '[[:alpha:]]' then '' else search_phone(${q}) end as phone
  `;
}

/**
 * The kinds whose other text holds a phone number, stored as its digits only (`search_phone`).
 * A query without letters also matches them when its digits, joined, start a word: so
 * "+49 30 1234" finds "+49 (30) 12-34", whatever separates the digits on either side. A query
 * that is no phone number makes a null `tsquery`, which matches nothing: `and` would not stop an
 * empty one from being parsed, which is an error.
 */
const PHONE_KINDS: readonly SearchKind[] = ["contact_person"];
const phoneMatches = sql<boolean>`coalesce(
  s.kind in (${sql.join(PHONE_KINDS)})
    and s.words @@ (quote_literal(nullif(q.phone, '')) || ':*')::tsquery,
  false
)`;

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
 * Every query word matches, or the query is a phone number that does. The first word is also checked on its own: the same condition, but one
 * Postgres answers from the search table's two GIN indexes before checking every word row by row.
 */
const matches = sql<boolean>`(cardinality(q.words) > 0
  and ${wordMatches(sql`q.words[1]`)}
  and not exists (
    select 1 from unnest(q.words) as word where not ${wordMatches(sql`word`)}
  )) or ${phoneMatches}`;

/**
 * How well a match matches, best first: 1 its name is the query, 2 its name starts with the query,
 * 3 every query word starts a word of its name, 4 the other text matches too (a phone number
 * included), 5 only by typo.
 */
const tier = sql<number>`case
  when s.name_text = q.folded then 1
  when starts_with(s.name_text, q.folded) then 2
  when ${everyWordStarts(sql`search_words(s.name_text)`)} then 3
  when ${everyWordStarts(sql`s.words`)} or ${phoneMatches} then 4
  else 5
end`;

interface Ranked {
  kind: SearchKind;
  id: string;
  total: number;
}

/** Each kind's best matches, ranked: by tier, open before finished, then by name. */
async function bestMatches(db: Db, q: string, perKind: number): Promise<Ranked[]> {
  const { rows } = await sql<Ranked>`
    with q as (${foldedQuery(q)}),
    matched as (
      select s.kind, s.record_id, s.finished, s.name_text, ${tier} as tier
      from search_entries s cross join q
      where not s.archived and ${matches}
    ),
    ranked as (
      select
        kind,
        record_id,
        row_number() over (
          partition by kind order by tier, finished, name_text, record_id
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
const loaders: Record<SearchKind, (db: Db, ids: string[]) => Promise<SearchResult[]>> = {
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
  contact_person: async (db, ids) => {
    const rows = await db
      .selectFrom("contact_persons as p")
      .innerJoin("companies as c", "c.id", "p.company_id")
      .select([
        "p.id",
        "p.first_name",
        "p.last_name",
        "p.archived_at",
        "c.id as company_id",
        "c.name as company_name",
      ])
      .where("p.id", "in", ids)
      .execute();
    return rows.map((row) => ({
      kind: "contact_person",
      id: row.id,
      title: `${row.first_name} ${row.last_name}`,
      company: { id: row.company_id, name: row.company_name },
      state: row.archived_at === null ? null : "archived",
    }));
  },
  user: async (db, ids) => {
    const rows = await db
      .selectFrom("users")
      .select(["id", "display_name", "deactivated_at"])
      .where("id", "in", ids)
      .execute();
    return rows.map((row) => ({
      kind: "user",
      id: row.id,
      title: row.display_name,
      company: null,
      state: row.deactivated_at === null ? null : "deactivated",
    }));
  },
};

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
