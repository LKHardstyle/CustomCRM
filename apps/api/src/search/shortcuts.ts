import {
  RELATIONSHIPS,
  relationshipLabels,
  type Relationship,
  type SearchShortcut,
} from "@customcrm/shared";
import { sql } from "kysely";
import type { Db } from "../db/database.ts";
import { foldedQuery, matches, tier } from "./repository.ts";

type ShortcutRow =
  | { kind: "stage"; stage_id: string; relationship: null; name: string; count: number }
  | {
      kind: "relationship";
      stage_id: null;
      relationship: Relationship;
      name: string;
      count: number;
    };

/**
 * The shortcuts a query offers (#103): each Stage and each Relationship whose displayed name the
 * query matches, the same way a record's name matches (`matches`), with its count. Neither is in
 * the search table: there are few, so their names are folded here, as the query is. Relationships
 * are named as the app names them (`relationshipLabels`), so the names come from here.
 *
 * Best match first (`tier`); then Stages, in their order, before Relationships, in the app's order.
 */
export async function searchShortcuts(db: Db, query: string): Promise<SearchShortcut[]> {
  const relationships = sql.join(
    RELATIONSHIPS.map(
      (relationship, index) =>
        sql`(${relationship}::text, ${relationshipLabels[relationship]}::text, ${index}::int)`,
    ),
  );
  const { rows } = await sql<ShortcutRow>`
    with q as (${foldedQuery(query)}),
    shortcuts as (
      select 'stage' as kind, st.id as stage_id, null::text as relationship, st.name, 0 as list,
        st.position
      from stages st
      union all
      select 'relationship', null, r.relationship, r.name, 1, r.position
      from (values ${relationships}) as r (relationship, name, position)
    ),
    s as (
      select *, search_fold(name) as name_text, search_words(search_fold(name)) as words
      from shortcuts
    )
    select
      s.kind,
      s.stage_id,
      s.relationship,
      s.name,
      case s.kind
        -- As the pipeline counts them: open Deals, neither archived nor at an archived Company.
        when 'stage' then (
          select count(*)::int
          from deals d
          join companies c on c.id = d.company_id
          where d.stage_id = s.stage_id
            and d.state = 'open'
            and d.archived_at is null
            and c.archived_at is null
        )
        -- As the Companies list's filter finds them: active Companies that have it.
        else (
          select count(*)::int
          from company_relationships cr
          join companies c on c.id = cr.company_id
          where cr.relationship = s.relationship
            and c.archived_at is null
        )
      end as count
    from s cross join q
    where ${matches}
    order by ${tier}, s.list, s.position
  `.execute(db);
  return rows.map((row) =>
    row.kind === "stage"
      ? { kind: "stage", id: row.stage_id, name: row.name, count: row.count }
      : {
          kind: "relationship",
          relationship: row.relationship,
          name: row.name,
          count: row.count,
        },
  );
}
