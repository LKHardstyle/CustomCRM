# ADR 0006: Owners act as Admins for their own Companies

Status: accepted (2026-12-10), amended (2026-12-15)

Until now a User's **Role** alone decided what they may do: Members work with the records, and only Admins archive, restore, see the Archived view and read archived History. We decided that a Company's **Owners** may do all of that too, but only for that Company and its Contact persons and Interactions. Being an Owner is not a Role: Anna can be a Member everywhere and still archive and restore at Initech, which she owns. The Team wants the people who look after a Company to tidy it up and undo their own mistakes without waiting for an Admin. Admins keep these powers for every Company.

Because Owners carry these powers, choosing Owners is guarded too: only Admins and a Company's current Owners may change its Owners, and a Member can never add themselves. Otherwise any Member could make themselves an Owner and gain an Admin's powers.

## Considered Options

- **Roles as the only gate** (Owner as a label with no powers) keeps every access check a static property of the route. It was rejected because Owners would have to ask an Admin to undo every archive.
- **Owner as a third Role** would keep access static, but it would give an Owner of one Company Admin powers at every Company.

## Consequences

- Whether a request may archive, restore or see an archived record now depends on the record, not only on the route. The check has to read the Company's current Owners in the same transaction as the change, so that an Owner removed a moment earlier can't still archive.
- Powers follow the current Owners. Someone who stops being an Owner can no longer restore what they archived there. Restoring a Contact person into another Company needs Admin or Owner rights at both.
- The Archived view is no longer Admin-only. Its lists are filtered to what each User may see.
- The **Admin** and **Note** entries in `GLOSSARY.md` no longer say that only Admins archive.
- Owners and Admins may also edit a Company's **Follow-ups** and mark them Done (see the amendment below). Unlike an Interaction, who may edit a Follow-up therefore depends on the Company's current Owners as well as on the Follow-up's own Users, and is checked in the same transaction as the edit.

## Amended (2026-12-15): Follow-ups

Only the Users a **Follow-up** is for may edit it and mark it Done or not Done. If they all leave the Team, nobody could close it. So a Company's Owners, and Admins, may also edit that Company's Follow-ups and mark them Done or not Done, for example to hand a departing colleague's work to someone else (#62). Archiving and restoring Follow-ups stay as for Interactions: Admins, and Owners for their own Companies. The creator of a Follow-up gets no extra power, the same as the User who logs an Interaction.
