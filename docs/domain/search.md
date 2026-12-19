# Search

**Search** finds records from one box in the app header, wherever the User is. The design is ADR 0008: one search table with a row per searchable record, holding its text already folded, kept current by triggers on the source tables. See `GLOSSARY.md` for the terms.

Search finds **Companies** and **Interactions**. Further kinds of record follow (#64).

## Matching

- A query matches a record when **every word** of it starts a word of the record. "glo sup" finds "Globex Supplies"; "glo xyz" finds nothing; "ini" does not find "Definitive". Words are runs of letters and digits, in the query and the record alike: "initech.de" is "initech" and "de".
- **Case and accents** don't matter, and ü, ö, ä and ß also match ue, oe, ae and ss: "Muller", "Mueller" and "Müller" find each other, and "Strasse" finds "Straße". Both the record and the query are folded the same way: lowercased, accents removed, then ae, oe and ue turned into a, o and u. That makes "Michael" findable by "Michal" too, a price the ADR accepts.
- A query word of **4 or more letters** may also match a word of the record's **name** with a typo ("Initek" finds "Initech"), at `pg_trgm`'s default word similarity of 0.6. Other fields only ever match by word prefix.
- What a **Company** matches on:

  | Field                                               | How              |
  | --------------------------------------------------- | ---------------- |
  | Name                                                | prefix and typo  |
  | Legal name, city, VAT ID                            | word prefix only |
  | Website, without its scheme, `www.` and final slash | word prefix only |

- What an **Interaction** matches on: its **summary**, by word prefix only, never by typo, as it has no name or title. An Interaction without a summary is never found. Its Company, Contact persons and Users are not its text: searching a Company's name doesn't return its Interactions.
- An **archived** record is never found. Results are always current: creating, editing, archiving and restoring a record is reflected in the next search, because the database updates the search table in the same transaction.

## Ranking

Results come in tiers, best first:

1. the name is the query;
2. the name starts with the query;
3. every query word starts a word of the name;
4. the query matches another field;
5. the query matches only with a typo.

Within a tier, Interactions come newest first, by when they happened; other records come by name, ignoring case and accents. An Interaction always matches in tier 4, as its summary is "another field".

## The dropdown

- The header box opens with `/` (when the User isn't typing elsewhere) or Ctrl+K. It searches 250 ms after the User stops typing, from 2 characters.
- The dropdown shows each kind with matches as a group: its best 3 results and "See all N". It says when nothing matches.
- An Interaction shows the **snippet** of its summary around the first word the query matched (at most 160 characters, cut between words, with "…" where it is cut), and under it its kind, direction, date, Company and Contact persons.
- The arrow keys move through the results, Enter opens the selected one, and Esc closes the dropdown. A Company opens its page. An Interaction opens its Company's page at `?interaction=<id>`: the Interactions tab, loading older pages until the Interaction is listed, scrolled to it and marked.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/search/routes.ts`. Searches are reads, so they write no History.

| Method | Path          | Role   | Purpose                                                                                        |
| ------ | ------------- | ------ | ---------------------------------------------------------------------------------------------- |
| GET    | `/api/search` | Member | The dropdown for `q` (2–200 characters, trimmed): each kind with matches, its total and best 3 |

A `q` shorter than 2 or longer than 200 characters after trimming is `400`, at `/q`. A query with no letters or digits finds nothing.
