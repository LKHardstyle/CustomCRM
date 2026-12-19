# Search

**Search** finds records from one box in the app header, wherever the User is. The design is ADR 0008: one search table with a row per searchable record, holding its text already folded, kept current by triggers on the source tables. See `GLOSSARY.md` for the terms.

Search finds **Companies**, **Deals**, **Contracts**, **Products**, **Supplies** and **Users**. Further kinds of record follow (#64).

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

- A **Product** matches on its name, by prefix and typo. A retired one is found too, marked **Retired**.
- A **Supply** matches on every one of its names, primary or other, each by prefix and typo; the result shows its primary name. A merged Supply has no names of its own any more: its names find the Supply it was merged into, and it is never found itself.
- What a **User** matches on: their display name, by prefix and typo. Never their email.
- A **Deal** matches on its title, by prefix and typo, and on the names of the Products on its lines, by word prefix only. A query's words may be spread over both: "expansion licence" finds the Deal "Expansion" selling an "Enterprise Licence". A won or lost Deal is found too, marked **Won** or **Lost**.
- A **Contract** has no name. A partnership Contract matches on what it is about and what it accomplishes; a sales or supplier Contract on the names of the Products or Supplies on its lines, every name of a Supply. All of them by word prefix only. A Contract with an end date is found too, marked **Ended**, even when that day hasn't come yet, since it can't be changed any more. A one-time Contract that has run past its period has no end date, so it isn't marked.
- The names of the Products and Supplies on a Deal's or a Contract's lines are read when searching, never stored on the Deal's or Contract's row in the search table (ADR 0008). Renaming a Product, or changing or merging a Supply's names, rewrites no Deal or Contract there, and they are found by the names their Products and Supplies have now.
- A **Deactivated** User is found too, marked Deactivated. Being Deactivated, and becoming active again on signing in, are reflected in the next search; so is a new User's first sign-in and a changed display name.
- An **archived** record is never found. Results are always current: creating, editing, archiving and restoring a record, renaming or retiring a Product, adding, removing and renaming a Supply's names, merging Supplies, winning and losing a Deal and ending a Contract are reflected in the next search, because the database updates the search table in the same transaction.

## Ranking

Results come in tiers, best first:

1. the name is the query;
2. the name starts with the query;
3. every query word starts a word of the name;
4. the query matches another field;
5. the query matches only with a typo.

For a record with several names (a Supply), tiers 1 and 2 hold when any one of its names is, or starts with, the query, and tier 3 when every query word starts a word of its names, in any of them.

A match through a line's Product or Supply ranks as a match in another field (tier 4): a Deal titled "Licence renewal" comes before one that only sells a licence.

Within a tier, records in use come before finished ones (a won or lost Deal, an ended Contract, a retired Product, a Deactivated User), then by name, ignoring case and accents. Contracts have no name: within a tier they come in a fixed order that means nothing (by id).

## The dropdown

- The header box opens with `/` (when the User isn't typing elsewhere) or Ctrl+K. It searches 250 ms after the User stops typing, from 2 characters.
- The dropdown shows each kind with matches as a group: its best 3 results and "See all N". It says when nothing matches.
- A result shows its Company when it has one, and its state when it has one, such as **Won**, **Ended**, **Retired** or **Deactivated**. A Contract shows its term, kind and start date, as the Company page names it: "Partnership Contract from 1 Feb 2026".
- The arrow keys move through the results, Enter opens the selected one, and Esc closes the dropdown. A Company and a Supply open their pages; a Deal or a Contract opens its Company's page with it open (`?deal=` or `?contract=`); a User opens their Interactions list. A Product opens the Catalogue in **Admin settings** for an Admin, and for a Member a read-only **Product** page (`/products/<id>`) with its name, price and whether it is retired, read from the Products list.
- "See all N" opens the results page on that kind. Enter with nothing selected opens it on the first kind with results; pressed before the dropdown has answered, the page finds that kind itself.

## The results page

- `/search?q=…&type=…` shows one tab per kind with its count, and the chosen kind's matches ranked as in the dropdown, 50 at a time with "Show more". The query and the kind are in the URL, so a search can be bookmarked, shared and reloaded.
- Each result shows its title, its Company where it has one, and its state marker (Done, Won, Lost, Ended, Retired, Deactivated or Archived), and opens where the dropdown opens it.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/search/routes.ts`. Searches are reads, so they write no History.

| Method | Path          | Role   | Purpose                                                                                                                       |
| ------ | ------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/search` | Member | The dropdown for `q` (2–200 characters, trimmed): each kind with matches, its total and best 3; with `type`, the results page |

Without `type`, the answer is `{groups}`: each kind with matches, in the fixed kind order, with its total and best 3. With `type`, it is `{items, total, kinds}`: that kind's matches in rank order, `limit` (1–100, default 50) from `offset`, their exact total, and every kind's total in the fixed kind order, a kind without matches at 0.

A `q` shorter than 2 or longer than 200 characters after trimming is `400`, at `/q`; so is `limit` or `offset` without `type`, at `/limit` or `/offset`. A query with no letters or digits finds nothing.
