import {
  SEARCH_DROPDOWN_LIMIT,
  SEARCH_KINDS,
  SEARCH_SNIPPET_MAX,
  type InteractionDirection,
  type InteractionKind,
  type SearchDropdown,
  type SearchGroup,
  type SearchKind,
  type SearchPage,
  type SearchResult,
} from "@customcrm/shared";
import { sql, type Expression, type RawBuilder } from "kysely";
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

/**
 * The query, folded, its words, and its digits if it has no letters and so may be a phone number.
 * One row; every match condition reads it.
 */
export function foldedQuery(q: string): RawBuilder<unknown> {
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
const PHONE_KINDS: readonly SearchKind[] = ["contact-person"];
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
export const matches = sql<boolean>`(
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
 * Whether the record of this kind with this id matches the query as Search matches it, archived or
 * not: for the other search boxes (#106), which keep their own filters, order and paging. A record
 * without a row in the search table (a merged Supply) never matches.
 */
export function searchFinds(
  kind: SearchKind,
  q: string,
  id: Expression<string>,
): RawBuilder<boolean> {
  return sql<boolean>`${id} in (
    select s.record_id
    from search_entries s cross join (${foldedQuery(q)}) as q
    where s.kind = ${kind} and ${matches}
  )`;
}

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
export const tier = sql<number>`case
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
 * The query (`q`) and every record it matches (`matched`), optionally of one kind only, then each
 * match's position within its kind (`ranked`): active before archived, then by tier, open before
 * finished, then Interactions newest first, Follow-ups by due day, earliest first, and everything
 * else by name. Each of `happened_at` and `due_on` is null for every other kind, so neither
 * reorders the others.
 */
function rankedMatches(db: Db, q: string, { kind, archivedFor }: Scope = {}): RawBuilder<unknown> {
  return sql`
    with q as (${foldedQuery(q)}),
    matched as (
      select
        s.kind, s.record_id, s.archived, s.finished, s.happened_at, s.due_on, s.name_text,
        ${tier} as tier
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
          partition by kind
          order by archived, tier, finished, happened_at desc nulls last, due_on, name_text, record_id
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
async function load(
  db: Db,
  kind: SearchKind,
  matches: Match[],
  q: string,
): Promise<SearchResult[]> {
  if (matches.length === 0) return [];
  const loaded = await loaders[kind](
    db,
    matches.map((match) => match.id),
    q,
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
const loaders: Record<SearchKind, (db: Db, ids: string[], q: string) => Promise<SearchResult[]>> = {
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
  "contact-person": async (db, ids) => {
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
      kind: "contact-person",
      id: row.id,
      title: `${row.first_name} ${row.last_name}`,
      company: { id: row.company_id, name: row.company_name },
      state: row.archived_at === null ? null : "archived",
    }));
  },
  "follow-up": async (db, ids) => {
    const rows = await db
      .selectFrom("follow_ups as f")
      .innerJoin("companies as c", "c.id", "f.company_id")
      .select([
        "f.id",
        "f.description",
        sql<string>`to_char(f.due_on, 'YYYY-MM-DD')`.as("due_date"),
        "f.done_at",
        "f.archived_at",
        "c.id as company_id",
        "c.name as company_name",
      ])
      .where("f.id", "in", ids)
      .execute();
    return rows.map((row) => ({
      kind: "follow-up",
      id: row.id,
      title: row.description,
      company: { id: row.company_id, name: row.company_name },
      state: row.archived_at !== null ? "archived" : row.done_at !== null ? "done" : null,
      dueDate: row.due_date,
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
        q,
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
      q,
    ),
    total: totals.get(type) ?? 0,
    kinds: SEARCH_KINDS.map((kind) => ({ kind, total: totals.get(kind) ?? 0 })),
  };
}
