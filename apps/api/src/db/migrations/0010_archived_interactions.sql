-- Archiving and restoring Interactions (see GLOSSARY.md, Archived and Restored). An Admin archives
-- an Interaction on its own, or it is archived along with its Company and restored with it.

alter table interactions
  add column archived_at timestamptz,
  -- Set when archived: on its own (false) or along with its Company (true), as for Contact persons.
  add column archived_along_with_company boolean;

-- Companies could be archived before Interactions could (#49 to #53). Their Interactions stayed
-- active and were only hidden while the Company was archived. They were archived along with it in
-- every sense but the record: mark them so, at the Company's archived_at, so that restoring the
-- Company restores them too. As migration 0004 did for Contact persons, no History entries are
-- invented for them.
update interactions i
set archived_at = c.archived_at, archived_along_with_company = true
from companies c
where c.id = i.company_id and c.archived_at is not null;

alter table interactions add constraint interactions_archived_along_check
  check ((archived_at is null) = (archived_along_with_company is null));

-- The Archived view lists them most recently archived first.
create index interactions_archived_idx on interactions (archived_at desc, id)
  where archived_at is not null;

-- An Interaction's entry made by its Company's archive or restore points to the Company's entry,
-- as a Contact person's does. 0004_history.sql left this check unnamed: "cascaded_from only on a
-- Contact person's entry". Existing entries are only checked, never changed (ADR 0005), and the
-- append-only trigger of 0004_history.sql still covers every row of the table.
alter table history_entries drop constraint history_entries_check1;

alter table history_entries add constraint history_entries_cascaded_from_check
  check (cascaded_from is null or contact_person_id is not null or interaction_id is not null);
