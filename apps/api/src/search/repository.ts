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
export function foldedQuery(query: string): RawBuilder<unknown> {
  return sql`
    select
      search_fold(${query}) as folded,
      array(
        select word from regexp_split_to_table(search_fold(${query}), '[^[:alnum:]]+') as word
        where word <> ''
      ) as words,
      case when search_fold(${query}) ~ '[[:alpha:]]' then '' else search_phone(${query}) end as phone
  `;
}

/** A kind as SQL writes it, checked against `SearchKind`. */
function kindLiteral(kind: SearchKind): RawBuilder<SearchKind> {
  return sql.lit(kind);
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
 * Every query word matches, or the query is a phone number that does. Parenthesised whole, as
 * callers add conditions with `and`. For anything with words and a name text, such as a shortcut;
 * rows of the search table are found with `matchingRows`.
 */
export const matches = sql<boolean>`(
  (
    cardinality(q.words) > 0
    and not exists (
      select 1 from unnest(q.words) as word where not ${wordMatches(sql`word`, sql`s.words`)}
    )
  )
  or ${phoneMatches}
)`;

/** The kinds with lines, which also match the names of their lines' Products and Supplies. */
const LINE_KINDS: readonly SearchKind[] = ["deal", "contract"];

/**
 * The words of the Products and Supplies on a Deal's or a Contract's lines, every name of a Supply.
 * They are read from those Products' and Supplies' own rows of the search table when searching,
 * never stored on the Deal's or Contract's row (ADR 0008), so a renamed Product or a merged Supply
 * is found by the names it has now. Empty for other kinds.
 */
const lineWords = sql`coalesce((
  select search_words(string_agg(line_entry.name_text, ' '))
  from (
    select ${kindLiteral("product")} as kind, dl.product_id as id
    from deal_lines dl
    where s.kind = ${kindLiteral("deal")} and dl.deal_id = s.record_id
    union all
    select
      case when cl.product_id is null then ${kindLiteral("supply")} else ${kindLiteral("product")} end,
      coalesce(cl.product_id, cl.supply_id)
    from contract_lines cl
    where s.kind = ${kindLiteral("contract")} and cl.contract_id = s.record_id
  ) as line
  join search_entries line_entry on line_entry.kind = line.kind and line_entry.record_id = line.id
), ''::tsvector)`;

/** A record's words, with those of its lines' Products and Supplies. */
const allWords = sql`(s.words || ${lineWords})`;

/**
 * The Deals and Contracts with a line of a Product or Supply that the query's first word starts a
 * name of, found from those Products' and Supplies' rows through the search table's index.
 */
const lineHits = sql`
  select ${kindLiteral("deal")} as kind, dl.deal_id as record_id
  from search_entries line_entry cross join q
  join deal_lines dl on dl.product_id = line_entry.record_id
  where line_entry.kind = ${kindLiteral("product")}
    and ${wordStarts(sql`q.words[1]`, sql`line_entry.words`)}
  union
  select ${kindLiteral("contract")}, cl.contract_id
  from search_entries line_entry cross join q
  join contract_lines cl on
    (line_entry.kind = ${kindLiteral("product")} and cl.product_id = line_entry.record_id)
    or (line_entry.kind = ${kindLiteral("supply")} and cl.supply_id = line_entry.record_id)
  where line_entry.kind in (${kindLiteral("product")}, ${kindLiteral("supply")})
    and ${wordStarts(sql`q.words[1]`, sql`line_entry.words`)}
`;

/**
 * Every query word matches a row of the search table, or a Product or Supply on its lines. The
 * lines are read only for a Deal or a Contract that a word doesn't match by its own text.
 */
const everyWordMatchesRecord = sql<boolean>`not exists (
  select 1 from unnest(q.words) as word
  where not (
    ${wordMatches(sql`word`, sql`s.words`)}
    or (s.kind in (${sql.join(LINE_KINDS)}) and ${wordStarts(sql`word`, lineWords)})
  )
)`;

/**
 * The rows of the search table the query (`q`, in scope) matches, of `kind` if given, among those
 * `where` keeps, each selecting `columns`. A union of the records the query's words match
 * themselves, those a phone number matches (only read for a query that may be one), and the Deals
 * and Contracts it matches only through a line. A branch that can't find a row of `kind` is left out.
 */
function matchingRows(
  columns: RawBuilder<unknown>,
  where: RawBuilder<boolean>,
  kind: SearchKind | undefined,
): RawBuilder<unknown> {
  const branches = [
    // The first word is also checked on its own, a condition EXPLAIN showed Postgres answering
    // from the two GIN indexes (a BitmapOr of them) before every word is checked row by row.
    sql`
      select ${columns}
      from search_entries s cross join q
      where ${where}
        and cardinality(q.words) > 0
        and ${wordMatches(sql`q.words[1]`, sql`s.words`)}
        and ${everyWordMatchesRecord}
    `,
  ];
  if (kind === undefined || PHONE_KINDS.includes(kind)) {
    branches.push(sql`
      select ${columns}
      from search_entries s cross join q
      where q.phone <> '' and ${where} and ${phoneMatches}
    `);
  }
  if (kind === undefined || LINE_KINDS.includes(kind)) {
    branches.push(sql`
      select ${columns}
      from (${lineHits}) as h
      join search_entries s on s.kind = h.kind and s.record_id = h.record_id
      cross join q
      where ${where} and ${everyWordMatchesRecord}
    `);
  }
  return sql.join(branches, sql` union `);
}

/**
 * Whether the record of this kind with this id matches the query as Search matches it, archived or
 * not: for the other search boxes (#106), which keep their own filters, order and paging. An empty
 * or missing query, an empty search box, keeps every record. A record without a row in the search
 * table (a merged Supply) never matches a query. The rows come from the same union as Search's, so
 * the query's first word is looked up in the search table's indexes rather than every row of the
 * kind being checked word by word.
 */
export function searchFinds(
  kind: SearchKind,
  query: string | undefined,
  id: Expression<string>,
): RawBuilder<boolean> {
  if (query === undefined || query === "") return sql<boolean>`true`;
  return sql<boolean>`${id} in (
    with q as not materialized (${foldedQuery(query)})
    ${matchingRows(sql`s.record_id`, sql<boolean>`s.kind = ${kind}`, kind)}
  )`;
}

/**
 * A record's names: a record with several (a Supply) keeps them in its name text apart, joined by
 * the unit separator U+001F (`search_names` in the migrations). Most records have one.
 */
const names = sql`string_to_array(s.name_text, chr(31))`;

/**
 * How well a match matches, best first: 1 a name of it is the query, 2 a name of it starts with
 * the query, 3 every query word starts a word of its names, 4 the other words (`words`) match too
 * (a phone number included), 5 only by typo.
 */
function tierBy(words: RawBuilder<unknown>): RawBuilder<number> {
  return sql<number>`case
    when q.folded = any(${names}) then 1
    when exists (select 1 from unnest(${names}) as name where starts_with(name, q.folded)) then 2
    when ${everyWordStarts(sql`search_words(s.name_text)`)} then 3
    when ${everyWordStarts(words)} or ${phoneMatches} then 4
    else 5
  end`;
}

/** The tier of anything with words and a name text, such as a shortcut. */
export const tier = tierBy(sql`s.words`);

/** The tier of a row of the search table: a match through a line's Product or Supply is tier 4. */
const recordTier = tierBy(allWords);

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
const visibilityCompany = sql<string>`
  case when s.kind = ${kindLiteral("company")} then s.record_id else s.company_id end
`;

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
function rankedMatches(
  db: Db,
  query: string,
  { kind, archivedFor }: Scope = {},
): RawBuilder<unknown> {
  const shown = shownRows(db, archivedFor);
  return sql`
    -- Inlined rather than materialized, though read in several places: EXPLAIN showed a
    -- materialized one leaves the indexes unused for one kind's page, and the phone branch
    -- reading every row.
    with q as not materialized (${foldedQuery(query)}),
    matched as (
      ${matchingRows(
        sql`s.kind, s.record_id, s.archived, s.finished, s.happened_at, s.due_on, s.name_text,
          ${recordTier} as tier`,
        kind === undefined ? shown : sql<boolean>`${shown} and s.kind = ${kind}`,
        kind,
      )}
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
async function bestMatches(db: Db, query: string, perKind: number): Promise<Ranked[]> {
  const { rows } = await sql<Ranked>`
    ${rankedMatches(db, query)}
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
  query: string,
  scope: Scope & { kind: SearchKind },
  limit: number,
  offset: number,
): Promise<Match[]> {
  const { rows } = await sql<Match>`
    ${rankedMatches(db, query, scope)}
    select record_id as id, archived
    from ranked
    where position > ${offset}
    order by position
    limit ${limit}
  `.execute(db);
  return rows;
}

/** How many matches each kind has; a kind without any is left out. */
async function totalsByKind(db: Db, query: string, scope: Scope): Promise<Map<SearchKind, number>> {
  const { rows } = await sql<{ kind: SearchKind; total: number }>`
    ${rankedMatches(db, query, scope)}
    select kind, count(*)::int as total from ranked group by kind
  `.execute(db);
  return new Map(rows.map((row) => [row.kind, row.total]));
}

/**
 * The results of one kind for these matches, in their order. Their state is decided here: an
 * archived match is marked Archived, whatever its kind; any other has the state its kind's loader
 * gives it, such as Done or Won.
 */
async function resultsOf(
  db: Db,
  kind: SearchKind,
  matches: Match[],
  query: string,
): Promise<SearchResult[]> {
  if (matches.length === 0) return [];
  const loaded = await loaderOf(kind)(
    db,
    matches.map((match) => match.id),
    query,
  );
  const results = new Map(loaded.map((result) => [result.id, result]));
  return matches.flatMap(({ id, archived }) => {
    const result = results.get(id);
    if (result === undefined) return [];
    return archived ? [{ ...result, state: "archived" as const }] : [result];
  });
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
 * table holds only folded text, never what is shown. The state a loader gives is the record's own
 * (Done, Won, Lost, Ended, Retired, Deactivated); whether it is archived is `resultsOf`'s to say.
 */
type Loader = (db: Db, ids: string[], query: string) => Promise<SearchResult[]>;

/**
 * The loader of this kind. A switch, not `loaders[kind]`: the kind comes from the request, and
 * indexing an object with it could reach a name every object has, such as `constructor`, were it
 * ever passed on unvalidated (CodeQL js/unvalidated-dynamic-method-call). TypeScript checks the
 * switch covers every kind.
 */
function loaderOf(kind: SearchKind): Loader {
  switch (kind) {
    case "company":
      return loaders.company;
    case "contact-person":
      return loaders["contact-person"];
    case "deal":
      return loaders.deal;
    case "contract":
      return loaders.contract;
    case "follow-up":
      return loaders["follow-up"];
    case "interaction":
      return loaders.interaction;
    case "product":
      return loaders.product;
    case "supply":
      return loaders.supply;
    case "user":
      return loaders.user;
  }
}

const loaders: Record<SearchKind, Loader> = {
  company: async (db, ids) => {
    const rows = await db
      .selectFrom("companies")
      .select(["id", "name"])
      .where("id", "in", ids)
      .execute();
    return rows.map((row) => ({
      kind: "company",
      id: row.id,
      title: row.name,
      company: null,
      state: null,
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
      state: null,
    }));
  },
  deal: async (db, ids) => {
    const rows = await db
      .selectFrom("deals as d")
      .innerJoin("companies as c", "c.id", "d.company_id")
      .select(["d.id", "d.title", "d.state", "c.id as company_id", "c.name"])
      .where("d.id", "in", ids)
      .execute();
    return rows.map((row) => ({
      kind: "deal",
      id: row.id,
      title: row.title,
      company: { id: row.company_id, name: row.name },
      state: row.state === "open" ? null : row.state,
    }));
  },
  contract: async (db, ids) => {
    const rows = await db
      .selectFrom("contracts as contract")
      .innerJoin("companies as c", "c.id", "contract.company_id")
      .select([
        "contract.id",
        "contract.kind",
        "contract.term",
        sql<string>`to_char(contract.starts_on, 'YYYY-MM-DD')`.as("start_date"),
        // Calendar days as text, so that no time zone can shift them to another day.
        sql<string | null>`to_char(contract.ends_on, 'YYYY-MM-DD')`.as("end_date"),
        "c.id as company_id",
        "c.name",
      ])
      .where("contract.id", "in", ids)
      .execute();
    return rows.map((row) => ({
      kind: "contract",
      id: row.id,
      title: contractTitle(row.kind, row.term),
      company: { id: row.company_id, name: row.name },
      state: row.end_date === null ? null : "ended",
      contractKind: row.kind,
      term: row.term,
      startDate: row.start_date,
      endDate: row.end_date,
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
      state: row.done_at === null ? null : "done",
      dueDate: row.due_date,
    }));
  },
  interaction: async (db, ids, query) => {
    const { rows } = await sql<InteractionRow>`
      with q as (${foldedQuery(query)})
      select
        interaction.id, interaction.kind, interaction.direction, interaction.happened_at,
        interaction.summary, c.id as company_id, c.name as company_name,
        ${firstMatchedWord(sql`interaction.summary`)} as matched_word
      from interactions interaction
      join companies c on c.id = interaction.company_id
      cross join q
      where interaction.id = any(${ids}::uuid[])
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
      state: null,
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
 * Runs Search's queries in a transaction of their own with Postgres's JIT compilation off. The
 * ranked query's estimated cost is high enough to have it compiled, which took 1.3 s per query on
 * 58,000 search rows, where running it took 1 to 7 ms (EXPLAIN ANALYZE, jit on and off).
 */
function withoutJit<T>(db: Db, run: (trx: Db) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await sql`set local jit = off`.execute(trx);
    return run(trx);
  });
}

/**
 * The dropdown's groups: for each kind with matches, its total and its best few, in the fixed kind
 * order. Its shortcuts come from `searchShortcuts`.
 */
export function searchDropdown(db: Db, query: string): Promise<Pick<SearchDropdown, "groups">> {
  return withoutJit(db, (trx) => dropdownGroups(trx, query));
}

async function dropdownGroups(db: Db, query: string): Promise<Pick<SearchDropdown, "groups">> {
  const ranked = new Map<SearchKind, Ranked[]>();
  for (const match of await bestMatches(db, query, SEARCH_DROPDOWN_LIMIT)) {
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
      results: await resultsOf(
        db,
        kind,
        best.map((match) => ({ id: match.id, archived: false })),
        query,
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
export function searchPage(db: Db, request: PageRequest): Promise<SearchPage> {
  return withoutJit(db, (trx) => resultsPage(trx, request));
}

interface PageRequest {
  query: string;
  type: SearchKind;
  limit: number;
  offset: number;
  archivedFor?: Actor;
}

async function resultsPage(
  db: Db,
  { query, type, limit, offset, archivedFor }: PageRequest,
): Promise<SearchPage> {
  const scope: Scope = archivedFor === undefined ? {} : { archivedFor };
  const totals = await totalsByKind(db, query, scope);
  return {
    items: await resultsOf(
      db,
      type,
      await pageOfMatches(db, query, { ...scope, kind: type }, limit, offset),
      query,
    ),
    total: totals.get(type) ?? 0,
    kinds: SEARCH_KINDS.map((kind) => ({ kind, total: totals.get(kind) ?? 0 })),
  };
}
