# Search

**Search** finds records from one box in the app header, wherever the User is. The design is ADR 0008: one search table with a row per searchable record, holding its text already folded, kept current by triggers on the source tables. See `GLOSSARY.md` for the terms.

Search finds **Companies**, **Contact persons** and **Users**. Further kinds of record follow (#64).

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

- What a **Contact person** matches on, across every Company (their Company's name does not make them match):

  | Field                     | How                                                  |
  | ------------------------- | ---------------------------------------------------- |
  | First and last name       | prefix and typo, in either order                     |
  | Email, job title          | word prefix only                                     |
  | Phone, as its digits only | prefix of the digits of a query without letters, too |

  A phone number is one word of its digits: "+49 30 1234", "4930" and "(49) 301" all find "+49 (30) 12-34", whatever separates the digits on either side. Digits typed among letters are words like any other: "Peter 4930" finds Peter on the phone's first digits, "Peter 30" does not.

- What a **User** matches on: their display name, by prefix and typo. Never their email.
- A **Deactivated** User is found too, marked Deactivated. Being Deactivated, and becoming active again on signing in, are reflected in the next search; so is a new User's first sign-in and a changed display name.
- An **archived** record is never found. Results are always current: creating, editing, archiving and restoring a record (a Contact person on their own or with their Company), and moving a Contact person to another Company, is reflected in the next search, because the database updates the search table in the same transaction.

## Ranking

Results come in tiers, best first:

1. the name is the query (a Contact person's name is first name, then last name);
2. the name starts with the query;
3. every query word starts a word of the name;
4. the query matches another field;
5. the query matches only with a typo.

Within a tier, records in use come before Deactivated Users, then by name, ignoring case and accents.

## The dropdown

- The header box opens with `/` (when the User isn't typing elsewhere) or Ctrl+K. It searches 250 ms after the User stops typing, from 2 characters.
- The dropdown shows each kind with matches as a group, Companies first, then Contact persons, then Users: its best 3 results and "See all N". A Contact person shows their Company next to their name. It says when nothing matches.
- The arrow keys move through the results, Enter opens the selected one (a Company or a Contact person opens their page; a User opens their Interactions list), and Esc closes the dropdown.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/search/routes.ts`. Searches are reads, so they write no History.

| Method | Path          | Role   | Purpose                                                                                        |
| ------ | ------------- | ------ | ---------------------------------------------------------------------------------------------- |
| GET    | `/api/search` | Member | The dropdown for `q` (2–200 characters, trimmed): each kind with matches, its total and best 3 |

A `q` shorter than 2 or longer than 200 characters after trimming is `400`, at `/q`. A query with no letters or digits finds nothing.
