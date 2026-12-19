# ADR 0008: Search uses one folded search table kept by triggers

Status: accepted (2026-12-19)

**Search** (#64) finds Companies, Contact persons, Interactions, Follow-ups, Deals, Contracts, Products, Supplies and Users from one box. Every other search box in the CRM matches the same way. A query matches when each of its words starts a word of the record. Case and accents are ignored, and names and titles also match with a typo. The Team writes in German, so "Muller" and "Mueller" both have to find "Müller". We keep one search table with a row per searchable record. It holds the record's text already folded, and triggers on the source tables keep it current. Matching uses Postgres full-text search with the `simple` configuration and prefix queries, plus `pg_trgm` word similarity on name and title fields only. `unaccent` and `pg_trgm` are the two extensions this needs.

The fold lowercases text, applies `unaccent` (ü → u, ß → ss), then turns ae, oe and ue into a, o and u. It is applied to the stored text and to the query alike. So "Michael" is stored as `michal` and is found by "Michal": we accept that noise to make ü, ue and u equal. Checked on Postgres 18.7:

- Müller, Mueller and Muller all fold to `muller`. Straße and Strasse fold to `strasse`.
- `to_tsvector('simple', …) @@ to_tsquery('simple', 'glo:* & sup:*')` finds "Globex Supplies", and `ini:*` does not find "Definitive".
- At the default `pg_trgm.word_similarity_threshold` of 0.6, word similarity matches Initek → Initech (0.71) and Gibons → Gibbons (0.67). It rejects Ini → Definitive (0.25) and Initech → Initrode (0.50).

## Considered Options

- **Substring `ILIKE`, as every list did before.** It is simple, but it can't rank, can't tolerate typos or umlaut spellings, and has to scan every table.
- **Trigram only.** It handles typos and substrings, but it ranks long texts such as a 5000-character Interaction summary badly and matches noise in them. Full-text search gives clean word-prefix matching there.
- **Full-text search only.** It can't find "Initech" from "Initek".
- **Folding in an index expression, without a table.** `unaccent` is only `STABLE`, so Postgres won't allow it in an index expression or a generated column. It would also mean one index per source table and one query per type.
- **Repository code updating the search table in each write's transaction.** Many writes change searchable text, including the archiving and restoring cascades and Supply merges. One forgotten path would leave the search silently stale. A trigger covers every path, including ones added later. This is the one place where the database, not a repository, keeps data in step.
- **German stemming.** Prefix matching already finds "Angebote" from "Angebot", and stemming would mismatch English text and names.

## Consequences

- Deals and Contracts match the names of the Products and Supplies on their lines through a join at query time. Those names are never copied into the search table, so renaming a Product or merging a Supply rewrites nothing.
- The table stores text and whether a record is archived, never who may see it. Who may see an archived record depends on current Ownership, so that is checked at query time (see ADR 0006).
- A new searchable field or record type needs a trigger change and a migration that fills the table for existing rows.
