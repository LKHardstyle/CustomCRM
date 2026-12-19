# Search

**Search** finds records from one box in the app header, wherever the User is. The design is ADR 0008: one search table with a row per searchable record, holding its text already folded, kept current by triggers on the source tables. See `GLOSSARY.md` for the terms.

Search finds **Companies** and **Users**. Further kinds of record follow (#64).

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

- What a **User** matches on: their display name, by prefix and typo. Never their email.
- A **Deactivated** User is found too, marked Deactivated. Being Deactivated, and becoming active again on signing in, are reflected in the next search; so is a new User's first sign-in and a changed display name.
- An **archived** record is never found, unless "include archived" is ticked on the results page (see below). Results are always current: creating, editing, archiving and restoring a record is reflected in the next search, because the database updates the search table in the same transaction.

## Ranking

Results come in tiers, best first:

1. the name is the query;
2. the name starts with the query;
3. every query word starts a word of the name;
4. the query matches another field;
5. the query matches only with a typo.

Within a tier, records in use come before Deactivated Users, then by name, ignoring case and accents.

## The dropdown

- The header box opens with `/` (when the User isn't typing elsewhere) or Ctrl+K. It searches 250 ms after the User stops typing, from 2 characters.
- The dropdown shows each kind with matches as a group: its best 3 results and "See all N". It says when nothing matches.
- The arrow keys move through the results, Enter opens the selected one (a Company opens its page; a User opens their Interactions list), and Esc closes the dropdown.
- "See all N" opens the results page on that kind. Enter with nothing selected opens it on the first kind with results; pressed before the dropdown has answered, the page finds that kind itself.

## The results page

- `/search?q=…&type=…` shows one tab per kind with its count, and the chosen kind's matches ranked as in the dropdown, 50 at a time with "Show more". The query and the kind are in the URL, so a search can be bookmarked, shared and reloaded.
- Each result shows its title, its Company where it has one, and its state marker (Done, Won, Lost, Ended, Retired, Deactivated or Archived), and opens where the dropdown opens it.

### Include archived

- Ticking **include archived** adds archived records to the chosen kind's tab and to every tab's count, for those who may see them by the Archived view's rule (see [contacts.md](contacts.md#what-owners-may-do)): an Admin sees all of them; a Member sees those of Companies they currently Own, a record counting under its Company (a Contact person under the Company they worked at). A Member who Owns none gets none. The toggle is offered to those who get the Archived view, and sits in the URL as `includeArchived=true`.
- The rule is checked at query time against the current Owners, never stored in the search table, so gaining or losing Ownership changes the next search.
- Archived results are marked Archived and come after every active one, ranked among themselves as active ones are.
- An archived result opens the Archived view, where archived records are read and restored: on its kind's tab, with that tab's search box (where it has one) holding the result's title, as `/archived?kind=…&search=…`.
- The dropdown never shows archived records.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/search/routes.ts`. Searches are reads, so they write no History.

| Method | Path          | Role   | Purpose                                                                                                                       |
| ------ | ------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/search` | Member | The dropdown for `q` (2–200 characters, trimmed): each kind with matches, its total and best 3; with `type`, the results page |

Without `type`, the answer is `{groups}`: each kind with matches, in the fixed kind order, with its total and best 3. With `type`, it is `{items, total, kinds}`: that kind's matches in rank order, `limit` (1–100, default 50) from `offset`, their exact total, and every kind's total in the fixed kind order, a kind without matches at 0. With `includeArchived=true` as well, the archived matches the reader may see are added after the active ones, marked `archived`, and counted in `total` and `kinds`.

A `q` shorter than 2 or longer than 200 characters after trimming is `400`, at `/q`; so is `limit`, `offset` or `includeArchived` without `type`, at `/limit`, `/offset` or `/includeArchived`. A query with no letters or digits finds nothing.
