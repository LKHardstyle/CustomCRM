import {
  SEARCH_DROPDOWN_LIMIT,
  SEARCH_KINDS,
  SEARCH_PAGE_LIMIT,
  type SearchDropdown,
  type SearchGroup,
  type SearchKind,
  type SearchPage,
  type SearchQueryData,
  type SearchResponse,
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
 * Every query word matches, or the query is a phone number that does. The first word is also
 * checked on its own: the same condition, but one Postgres answers from the search table's two GIN
 * indexes before checking every word row by row. Parenthesised whole, as callers add conditions
 * with `and`.
 */
const matches = sql<boolean>`(
  (
    cardinality(q.words) > 0
    and ${wordMatches(sql`q.words[1]`)}
    and not exists (
      select 1 from unnest(q.words) as word where not ${wordMatches(sql`word`)}
    )
  )
  or ${phoneMatches}
)`;

/**
 * A record's names: a record with several (a Supply) keeps them in its name text apart, joined by
 * the unit separator U+001F (`search_names` in the migrations). Most records have one.
 */
const names = sql`string_to_array(s.name_text, chr(31))`;

/**
 * How well a match matches, best first: 1 a name of it is the query, 2 a name of it starts with
 * the query, 3 every query word starts a word of its names, 4 the other text matches too (a
 * phone number included), 5 only by typo.
 */
const tier = sql<number>`case
  when q.folded = any(${names}) then 1
  when exists (select 1 from unnest(${names}) as name where starts_with(name, q.folded)) then 2
  when ${everyWordStarts(sql`search_words(s.name_text)`)} then 3
  when ${everyWordStarts(sql`s.words`)} or ${phoneMatches} then 4
  else 5
end`;

interface Ranked {
  kind: SearchKind;
  id: string;
  total: number;
}

/**
 * The query (`q`) and every record it matches (`matched`), optionally of one kind only, then each
 * match's position within its kind (`ranked`): by tier, open before finished, then by name.
 */
function rankedMatches(q: string, kind?: SearchKind): RawBuilder<unknown> {
  return sql`
    with q as (${foldedQuery(q)}),
    matched as (
      select s.kind, s.record_id, s.finished, s.name_text, ${tier} as tier
      from search_entries s cross join q
      where not s.archived and ${matches}
        ${kind === undefined ? sql`` : sql`and s.kind = ${kind}`}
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
  `;
}

/** Each kind's best matches, ranked. */
async function bestMatches(db: Db, q: string, perKind: number): Promise<Ranked[]> {
  const { rows } = await sql<Ranked>`
    ${rankedMatches(q)}
    select kind, record_id as id, total::int as total
    from ranked
    where position <= ${perKind}
    order by kind, position
  `.execute(db);
  return rows;
}

/** One kind's matches from `offset` on, at most `limit` of them, ranked. */
async function pageOfMatches(
  db: Db,
  q: string,
  kind: SearchKind,
  limit: number,
  offset: number,
): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`
    ${rankedMatches(q, kind)}
    select record_id as id
    from ranked
    where position > ${offset}
    order by position
    limit ${limit}
  `.execute(db);
  return rows.map((row) => row.id);
}

/** How many matches each kind has; a kind without any is left out. */
async function totalsByKind(db: Db, q: string): Promise<Map<SearchKind, number>> {
  const { rows } = await sql<{ kind: SearchKind; total: number }>`
    ${rankedMatches(q)}
    select kind, count(*)::int as total from ranked group by kind
  `.execute(db);
  return new Map(rows.map((row) => [row.kind, row.total]));
}

/** The results of one kind for these ids, in the order of the ids. */
async function load(db: Db, kind: SearchKind, ids: string[]): Promise<SearchResult[]> {
  if (ids.length === 0) return [];
  const results = new Map((await loaders[kind](db, ids)).map((r) => [r.id, r]));
  return ids.flatMap((id) => results.get(id) ?? []);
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
  product: async (db, ids) => {
    const rows = await db
      .selectFrom("products")
      .select(["id", "name", "retired_at"])
      .where("id", "in", ids)
      .execute();
    return rows.map((row) => ({
      kind: "product",
      id: row.id,
      title: row.name,
      company: null,
      state: row.retired_at === null ? null : "retired",
    }));
  },
  supply: async (db, ids) => {
    const rows = await db
      .selectFrom("supply_names")
      .select(["supply_id", "name"])
      .where("supply_id", "in", ids)
      .where("is_primary", "=", true)
      .execute();
    return rows.map((row) => ({
      kind: "supply",
      id: row.supply_id,
      title: row.name,
      company: null,
      state: null,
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
export async function searchDropdown(db: Db, q: string): Promise<SearchDropdown> {
  const ranked = new Map<SearchKind, Ranked[]>();
  for (const match of await bestMatches(db, q, SEARCH_DROPDOWN_LIMIT)) {
    ranked.set(match.kind, [...(ranked.get(match.kind) ?? []), match]);
  }
  const groups: SearchGroup[] = [];
  for (const kind of SEARCH_KINDS) {
    const best = ranked.get(kind) ?? [];
    const first = best[0];
    if (first === undefined) continue;
    groups.push({
      kind,
      total: first.total,
      results: await load(
        db,
        kind,
        best.map((match) => match.id),
      ),
    });
  }
  return { groups };
}

/**
 * The results page: one page of a kind's matches, ranked as in the dropdown, its total, and every
 * kind's total for the tabs, in the fixed kind order.
 */
export async function searchPage(
  db: Db,
  { q, type, limit, offset }: { q: string; type: SearchKind; limit: number; offset: number },
): Promise<SearchPage> {
  const totals = await totalsByKind(db, q);
  return {
    items: await load(db, type, await pageOfMatches(db, q, type, limit, offset)),
    total: totals.get(type) ?? 0,
    kinds: SEARCH_KINDS.map((kind) => ({ kind, total: totals.get(kind) ?? 0 })),
  };
}

/** The dropdown without `type`; the results page with it. */
export function search(db: Db, query: SearchQueryData): Promise<SearchResponse> {
  return query.type === undefined
    ? searchDropdown(db, query.q)
    : searchPage(db, {
        q: query.q,
        type: query.type,
        limit: query.limit ?? SEARCH_PAGE_LIMIT,
        offset: query.offset ?? 0,
      });
}
