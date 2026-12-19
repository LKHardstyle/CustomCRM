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

/** This query word starts a word of these words (a `tsvector`). */
function wordStarts(word: RawBuilder<unknown>, words: RawBuilder<unknown>): RawBuilder<boolean> {
  return sql<boolean>`${words} @@ (quote_literal(${word}) || ':*')::tsquery`;
}

/** This query word starts one of these words, or is close enough to a word of the record's name. */
function wordMatches(word: RawBuilder<unknown>, words: RawBuilder<unknown>): RawBuilder<boolean> {
  return sql<boolean>`(
    ${wordStarts(word, words)}
    or (char_length(${word}) >= ${TYPO_MIN_LENGTH} and ${word} operator(public.<%) s.name_text)
  )`;
}

/**
 * The words of the Products and Supplies on a Deal's or a Contract's lines (`l.words`), every name
 * of a Supply: read from their own rows of the search table when searching, never stored on the
 * Deal's or Contract's row (ADR 0008), so a renamed Product or a merged Supply is found by the
 * names it has now. Null for other kinds, and for a Contract without lines.
 */
const lineNames = sql`left join lateral (
  select search_words(string_agg(i.name_text, ' ')) as words
  from (
    select 'product' as kind, dl.product_id as id
    from deal_lines dl
    where s.kind = 'deal' and dl.deal_id = s.record_id
    union all
    select
      case when cl.product_id is null then 'supply' else 'product' end,
      coalesce(cl.product_id, cl.supply_id)
    from contract_lines cl
    where s.kind = 'contract' and cl.contract_id = s.record_id
  ) as line
  join search_entries i on i.kind = line.kind and i.record_id = line.id
) as l on true`;

/** A record's words, with those of its lines' Products and Supplies. */
const allWords = sql`(s.words || coalesce(l.words, ''::tsvector))`;

/**
 * The records the query's first word matches, found from the search table's two GIN indexes: those
 * it matches themselves, and the Deals and Contracts with a line whose Product or Supply it starts
 * a name of. Each is then checked against every word.
 */
const candidates = sql`
  select s.kind, s.record_id
  from search_entries s cross join q
  where cardinality(q.words) > 0 and ${wordMatches(sql`q.words[1]`, sql`s.words`)}
  union
  select 'deal', dl.deal_id
  from search_entries i cross join q
  join deal_lines dl on dl.product_id = i.record_id
  where i.kind = 'product' and ${wordStarts(sql`q.words[1]`, sql`i.words`)}
  union
  select 'contract', cl.contract_id
  from search_entries i cross join q
  join contract_lines cl on
    (i.kind = 'product' and cl.product_id = i.record_id)
    or (i.kind = 'supply' and cl.supply_id = i.record_id)
  where i.kind in ('product', 'supply') and ${wordStarts(sql`q.words[1]`, sql`i.words`)}
`;

/** Every query word matches the record, or a Product or Supply on its lines. */
const matches = sql<boolean>`not exists (
  select 1 from unnest(q.words) as word where not ${wordMatches(sql`word`, allWords)}
)`;

/**
 * A record's names: a record with several (a Supply) keeps them in its name text apart, joined by
 * the unit separator U+001F (`search_names` in the migrations). Most records have one.
 */
const names = sql`string_to_array(s.name_text, chr(31))`;

/**
 * How well a match matches, best first: 1 a name of it is the query, 2 a name of it starts with
 * the query, 3 every query word starts a word of its names, 4 the other text or a line's Product
 * or Supply matches too, 5 only by typo.
 */
const tier = sql<number>`case
  when q.folded = any(${names}) then 1
  when exists (select 1 from unnest(${names}) as name where starts_with(name, q.folded)) then 2
  when ${everyWordStarts(sql`search_words(s.name_text)`)} then 3
  when ${everyWordStarts(allWords)} then 4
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
    candidates as (${candidates}),
    matched as (
      select s.kind, s.record_id, s.finished, s.name_text, ${tier} as tier
      from candidates c
      join search_entries s on s.kind = c.kind and s.record_id = c.record_id
      cross join q
      ${lineNames}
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

/** A Contract has no name: "Ongoing sales Contract", "One-time supplier Contract", "Partnership Contract". */
function contractTitle(
  kind: "sales" | "supplier" | "partnership",
  term: "ongoing" | "one-time" | null,
): string {
  if (kind === "partnership") return "Partnership Contract";
  return `${term === "one-time" ? "One-time" : "Ongoing"} ${kind} Contract`;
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
  deal: async (db, ids) => {
    const rows = await db
      .selectFrom("deals as d")
      .innerJoin("companies as c", "c.id", "d.company_id")
      .select(["d.id", "d.title", "d.state", "d.archived_at", "c.id as company_id", "c.name"])
      .where("d.id", "in", ids)
      .execute();
    return rows.map((row) => ({
      kind: "deal",
      id: row.id,
      title: row.title,
      company: { id: row.company_id, name: row.name },
      state: row.archived_at !== null ? "archived" : row.state === "open" ? null : row.state,
    }));
  },
  contract: async (db, ids) => {
    const rows = await db
      .selectFrom("contracts as k")
      .innerJoin("companies as c", "c.id", "k.company_id")
      .select([
        "k.id",
        "k.kind",
        "k.term",
        sql<string>`to_char(k.starts_on, 'YYYY-MM-DD')`.as("start_date"),
        "k.ends_on",
        "k.archived_at",
        "c.id as company_id",
        "c.name",
      ])
      .where("k.id", "in", ids)
      .execute();
    return rows.map((row) => ({
      kind: "contract",
      id: row.id,
      title: contractTitle(row.kind, row.term),
      company: { id: row.company_id, name: row.name },
      state: row.archived_at !== null ? "archived" : row.ends_on === null ? null : "ended",
      contractKind: row.kind,
      term: row.term,
      startDate: row.start_date,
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
