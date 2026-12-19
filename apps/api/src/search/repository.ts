import {
  SEARCH_DROPDOWN_LIMIT,
  SEARCH_KINDS,
  type SearchDropdown,
  type SearchGroup,
  type SearchKind,
  type SearchPage,
  type SearchResult,
} from "@customcrm/shared";
import { sql, type RawBuilder } from "kysely";
import type { Actor } from "../auth/actor.ts";
import { readerHasAdminPowersAt } from "../contacts/owners.ts";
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
export function foldedQuery(q: string): RawBuilder<unknown> {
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
export const matches = sql<boolean>`cardinality(q.words) > 0
  and ${wordMatches(sql`q.words[1]`)}
  and not exists (
    select 1 from unnest(q.words) as word where not ${wordMatches(sql`word`)}
  )`;

/**
 * A record's names: a record with several (a Supply) keeps them in its name text apart, joined by
 * the unit separator U+001F (`search_names` in the migrations). Most records have one.
 */
const names = sql`string_to_array(s.name_text, chr(31))`;

/**
 * How well a match matches, best first: 1 a name of it is the query, 2 a name of it starts with
 * the query, 3 every query word starts a word of its names, 4 the other text matches too, 5 only
 * by typo.
 */
export const tier = sql<number>`case
  when q.folded = any(${names}) then 1
  when exists (select 1 from unnest(${names}) as name where starts_with(name, q.folded)) then 2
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
 * The Company whose Owners may see a row once it is archived: a Company itself, or the Company the
 * record belongs to (a Contact person's is the one they worked at). Null for kinds without one,
 * which are never archived.
 */
const visibilityCompany = sql<string>`case when s.kind = 'company' then s.record_id else s.company_id end`;

/**
 * Which rows count: active ones, and with `archivedFor` the archived ones that reader may see, by
 * the Archived view's rule checked now (an Admin all of them, a Member those of the Companies they
 * currently Own). Who Owns what is never stored in the search table.
 */
function shownRows(db: Db, archivedFor: Actor | undefined): RawBuilder<boolean> {
  return archivedFor === undefined
    ? sql<boolean>`not s.archived`
    : sql<boolean>`(not s.archived or ${readerHasAdminPowersAt(db, archivedFor, visibilityCompany)})`;
}

/** Which matches to rank: of one kind or all, and with archived ones the reader may see or not. */
interface Scope {
  kind?: SearchKind;
  archivedFor?: Actor;
}

/**
 * The query (`q`) and every record it matches (`matched`), then each match's position within its
 * kind (`ranked`): active before archived, then by tier, open before finished, then by name.
 */
function rankedMatches(db: Db, q: string, { kind, archivedFor }: Scope = {}): RawBuilder<unknown> {
  return sql`
    with q as (${foldedQuery(q)}),
    matched as (
      select s.kind, s.record_id, s.archived, s.finished, s.name_text, ${tier} as tier
      from search_entries s cross join q
      where ${shownRows(db, archivedFor)} and ${matches}
        ${kind === undefined ? sql`` : sql`and s.kind = ${kind}`}
    ),
    ranked as (
      select
        kind,
        record_id,
        archived,
        row_number() over (
          partition by kind order by archived, tier, finished, name_text, record_id
        ) as position,
        count(*) over (partition by kind) as total
      from matched
    )
  `;
}

/** Each kind's best matches, ranked. */
async function bestMatches(db: Db, q: string, perKind: number): Promise<Ranked[]> {
  const { rows } = await sql<Ranked>`
    ${rankedMatches(db, q)}
    select kind, record_id as id, total::int as total
    from ranked
    where position <= ${perKind}
    order by kind, position
  `.execute(db);
  return rows;
}

/** A match to show: its id, and whether it is archived. */
interface Match {
  id: string;
  archived: boolean;
}

/** One kind's matches from `offset` on, at most `limit` of them, ranked. */
async function pageOfMatches(
  db: Db,
  q: string,
  scope: Scope & { kind: SearchKind },
  limit: number,
  offset: number,
): Promise<Match[]> {
  const { rows } = await sql<Match>`
    ${rankedMatches(db, q, scope)}
    select record_id as id, archived
    from ranked
    where position > ${offset}
    order by position
    limit ${limit}
  `.execute(db);
  return rows;
}

/** How many matches each kind has; a kind without any is left out. */
async function totalsByKind(db: Db, q: string, scope: Scope): Promise<Map<SearchKind, number>> {
  const { rows } = await sql<{ kind: SearchKind; total: number }>`
    ${rankedMatches(db, q, scope)}
    select kind, count(*)::int as total from ranked group by kind
  `.execute(db);
  return new Map(rows.map((row) => [row.kind, row.total]));
}

/**
 * The results of one kind for these matches, in their order. An archived one is marked Archived,
 * whatever its kind.
 */
async function load(db: Db, kind: SearchKind, matches: Match[]): Promise<SearchResult[]> {
  if (matches.length === 0) return [];
  const loaded = await loaders[kind](
    db,
    matches.map((match) => match.id),
  );
  const results = new Map(loaded.map((r) => [r.id, r]));
  return matches.flatMap(({ id, archived }) => {
    const result = results.get(id);
    if (result === undefined) return [];
    return archived ? [{ ...result, state: "archived" as const }] : [result];
  });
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

/**
 * The dropdown's groups: for each kind with matches, its total and its best few, in the fixed kind
 * order. Its shortcuts come from `searchShortcuts`.
 */
export async function searchDropdown(db: Db, q: string): Promise<Pick<SearchDropdown, "groups">> {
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
        best.map((match) => ({ id: match.id, archived: false })),
      ),
    });
  }
  return { groups };
}

/**
 * The results page: one page of a kind's matches, ranked as in the dropdown, its total, and every
 * kind's total for the tabs, in the fixed kind order. With `archivedFor`, the archived records
 * that reader may see count too, after every active one.
 */
export async function searchPage(
  db: Db,
  {
    q,
    type,
    limit,
    offset,
    archivedFor,
  }: { q: string; type: SearchKind; limit: number; offset: number; archivedFor?: Actor },
): Promise<SearchPage> {
  const scope: Scope = archivedFor === undefined ? {} : { archivedFor };
  const totals = await totalsByKind(db, q, scope);
  return {
    items: await load(
      db,
      type,
      await pageOfMatches(db, q, { ...scope, kind: type }, limit, offset),
    ),
    total: totals.get(type) ?? 0,
    kinds: SEARCH_KINDS.map((kind) => ({ kind, total: totals.get(kind) ?? 0 })),
  };
}
