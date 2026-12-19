# Search

**Search** finds records from one box in the app header, wherever the User is. The design is ADR 0008: one search table with a row per searchable record, holding its text already folded, kept current by triggers on the source tables. See `GLOSSARY.md` for the terms.

Search finds **Companies**, **Contact persons**, **Deals**, **Contracts**, **Follow-ups**, **Interactions**, **Products**, **Supplies** and **Users**. It also offers **shortcuts** to a **Stage** or a **Relationship** (#103).

## Matching

Every other search box matches the same way, keeping its own filters, order and paging: the Companies list, a Company's Contact persons, the Archived view's Companies and Contact persons, the Supplies list, and the Company, Contact person and Supply pickers (see [contacts.md](contacts.md#searching) and [catalogue.md](catalogue.md)).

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

- What a **Follow-up** matches on: its description, by word prefix only. It has no name, so it never matches by typo, and it is never found by its Company's name.
- What an **Interaction** matches on: its **summary**, by word prefix only, never by typo, as it has no name or title. An Interaction without a summary is never found. Its Company, Contact persons and Users are not its text: searching a Company's name doesn't return its Interactions.
- A **Product** matches on its name, by prefix and typo. A retired one is found too, marked **Retired**.
- A **Supply** matches on every one of its names, primary or other, each by prefix and typo; the result shows its primary name. A merged Supply has no names of its own any more: its names find the Supply it was merged into, and it is never found itself.
- What a **User** matches on: their display name, by prefix and typo. Never their email.
- A **Deal** matches on its title, by prefix and typo, and on the names of the Products on its lines, by word prefix only. A query's words may be spread over both: "expansion licence" finds the Deal "Expansion" selling an "Enterprise Licence". A won or lost Deal is found too, marked **Won** or **Lost**.
- A **Contract** has no name. A partnership Contract matches on what it is about and what it accomplishes; a sales or supplier Contract on the names of the Products or Supplies on its lines, every name of a Supply. All of them by word prefix only. A Contract with an end date is found too, ranked as Ended, even when that day hasn't come yet, since it can't be changed any more; its result carries that end date and says when it ends (see the dropdown below). A one-time Contract that has run past its period has no end date, so it isn't marked.
- The names of the Products and Supplies on a Deal's or a Contract's lines are read when searching, never stored on the Deal's or Contract's row in the search table (ADR 0008). Renaming a Product, or changing or merging a Supply's names, rewrites no Deal or Contract there, and they are found by the names their Products and Supplies have now.
- A **Deactivated** User is found too, marked Deactivated. Being Deactivated, and becoming active again on signing in, are reflected in the next search; so is a new User's first sign-in and a changed display name.
- An **archived** record is never found, unless "include archived" is ticked on the results page (see below). Results are always current: creating, editing, archiving and restoring a record (a Contact person on their own or with their Company), moving a Contact person to another Company, marking a Follow-up Done or undoing that, winning and losing a Deal, ending a Contract, renaming or retiring a Product, adding, removing and renaming a Supply's names and merging Supplies are reflected in the next search, because the database updates the search table in the same transaction.

## Ranking

Results come in tiers, best first:

1. the name is the query (a Contact person has two names: first name, then last name, and last name, then first name);
2. the name starts with the query;
3. every query word starts a word of the name;
4. the query matches another field;
5. the query matches only with a typo.

For a record with several names (a Supply, or a Contact person's two orders), tiers 1 and 2 hold when any one of its names is, or starts with, the query, and tier 3 when every query word starts a word of its names, in any of them.

A match through a line's Product or Supply ranks as a match in another field (tier 4): a Deal titled "Licence renewal" comes before one that only sells a licence.

Within a tier, records in use come before finished ones (a **Done** Follow-up, marked Done; a won or lost Deal; an ended Contract; a retired Product; a Deactivated User). Then Interactions come newest first, by when they happened, Follow-ups by due day, earliest first, and other records by name, ignoring case and accents. An Interaction always matches in tier 4, as its summary is "another field". Contracts have no name: within a tier they come in a fixed order that means nothing (by id).

## Shortcuts

- Typing the name of a **Stage** or a **Relationship** offers a shortcut with a count: "Stage: Proposal · 12 open Deals", "Relationship: Prospect · 40 Companies". Stages and Relationships are never results, only shortcuts.
- A shortcut matches its displayed name the same way a record's name matches: every query word starts a word of it, or, from 4 letters, is close to one with a typo. So "prop" offers Proposal, and also Prospect as a typo match, after it. Stages follow their renames, additions and order at once: they aren't in the search table, their names are folded with the query. Relationships are matched by the name the app shows for them; once the UI has a language (#94), by the name in the User's.
- A Stage's count is its open Deals at active Companies, as the pipeline counts them; a Stage with none still offers a shortcut, with 0. A Relationship's count is its active Companies, as the Companies list's filter finds them.
- Shortcuts come best match first, by the same tiers as records; equally good ones list Stages, in the Stages' order, before Relationships, in the app's order.

## The dropdown

- The header box opens with `/` (when the User isn't typing elsewhere) or Ctrl+K. It searches 250 ms after the User stops typing, from 2 characters.
- The dropdown shows the shortcuts first, above every group, then each kind with matches as a group, in the fixed kind order (Companies, Contact persons, Deals, Contracts, Follow-ups, Interactions, Products, Supplies, Users): its best 3 results and "See all N". It says when nothing matches, neither a shortcut nor a record.
- A result shows its state when it has one, such as **Done**, **Won**, **Ended**, **Retired** or **Deactivated**. A Contact person shows their Company next to their name. A Deal shows its title and its Company; a Contract its term, kind and start date, as the Company page names it ("Partnership Contract from 1 Feb 2026"), and its Company. In place of a bare "Ended", a Contract with an end date shows that day: "Ends 31 Jan 2027" while it is after the viewer's today, "Ended 30 Jun 2026" from that day on, as the Company page's Contracts tab says it (a day the viewer's browser decides, as a Follow-up's due day is). A Follow-up result shows its description, its Company and its due day.
- An Interaction shows the **snippet** of its summary around the first word the query matched (at most 160 characters, cut between words, with "…" where it is cut), and under it its kind, direction, date, Company and Contact persons.
- The arrow keys move through the shortcuts and results, Enter opens the selected one, and Esc closes the dropdown. A Company, a Contact person and a Supply open their pages; a Deal or a Contract opens its Company's page with it open (`?deal=` or `?contract=`); a Follow-up opens its Company's page with `?followUp=`, scrolled to it and highlighted (see [follow-ups.md](follow-ups.md#web-app)); an Interaction opens its Company's page at `?interaction=<id>`: the Interactions tab, loading older pages until the Interaction is listed, scrolled to it and marked; a User opens their Interactions list. A Product opens the Catalogue in **Admin settings** for an Admin (`/admin?product=<id>`), with retired Products shown, scrolled to it and highlighted, and for a Member a read-only **Product** page (`/products/<id>`) with its name, price and whether it is retired, read from the Products list. A Stage shortcut opens the pipeline filtered to that Stage (`/pipeline?stage=`: only its column, without won and lost Deals, see [deals.md](deals.md)); a Relationship shortcut opens the Companies list filtered to that Relationship.
- "See all N" opens the results page on that kind. Enter with nothing selected opens it on the first kind with results; pressed before the dropdown has answered, the page finds that kind itself.

## The results page

- `/search?q=…&type=…` shows one tab per kind with its count, and the chosen kind's matches ranked as in the dropdown, 50 at a time with "Show more". The query and the kind are in the URL, so a search can be bookmarked, shared and reloaded. It shows records only, no shortcuts.
- Each result shows its title, its Company where it has one, and its state marker (Done, Won, Lost, Retired, Deactivated or Archived; for a Contract with an end date "Ends …" or "Ended …", as in the dropdown), and opens where the dropdown opens it.

### Include archived

- Ticking **include archived** adds archived records to the chosen kind's tab and to every tab's count, for those who may see them by the Archived view's rule (see [contacts.md](contacts.md#what-owners-may-do)): an Admin sees all of them; a Member sees those of Companies they currently Own, a record counting under its Company (a Contact person under the Company they worked at). A Member who Owns none gets none. The toggle is offered to those who get the Archived view, and sits in the URL as `includeArchived=true`.
- The rule is checked at query time against the current Owners, never stored in the search table, so gaining or losing Ownership changes the next search.
- Archived results are marked Archived and come after every active one, ranked among themselves as active ones are.
- An archived result opens the Archived view, where archived records are read and restored: on its kind's tab, with that tab's search box (where it has one) holding the result's title, as `/archived?kind=…&search=…`.
- The dropdown never shows archived records.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/search/routes.ts`. Searches are reads, so they write no History.

| Method | Path          | Role   | Purpose                                                                                                                                             |
| ------ | ------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/search` | Member | The dropdown for `q` (2–200 characters, trimmed): its `shortcuts`, then each kind with matches, its total and best 3; with `type`, the results page |

Without `type`, the answer is `{shortcuts, groups}`: the shortcuts the query matches, best first, then each kind with matches, in the fixed kind order, with its total and best 3. With `type`, it is `{items, total, kinds}`: that kind's matches in rank order, `limit` (1–100, default 50) from `offset`, their exact total, and every kind's total in the fixed kind order, a kind without matches at 0. With `includeArchived=true` as well, the archived matches the reader may see are added after the active ones, marked `archived`, and counted in `total` and `kinds`.

A `q` shorter than 2 or longer than 200 characters after trimming is `400`, at `/q`; so is `limit`, `offset` or `includeArchived` without `type`, at `/limit`, `/offset` or `/includeArchived`. A query with no letters or digits finds nothing.
