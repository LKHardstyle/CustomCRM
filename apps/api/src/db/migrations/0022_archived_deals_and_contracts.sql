-- Archiving Deals and Contracts (#92), as Interactions and Follow-ups are archived: on their own
-- (false) or along with their Company (true). Contracts of every kind share one table, so this
-- covers them all. New columns whose existing rows get null: nothing was archived before. Nothing
-- is ever deleted.

alter table deals
  add column archived_at timestamptz,
  add column archived_along_with_company boolean,
  add constraint deals_archived_along_check
    check ((archived_at is null) = (archived_along_with_company is null));

alter table contracts
  add column archived_at timestamptz,
  add column archived_along_with_company boolean,
  add constraint contracts_archived_along_check
    check ((archived_at is null) = (archived_along_with_company is null));

-- The Archived view lists them most recently archived first.
create index deals_archived_idx on deals (archived_at desc, id) where archived_at is not null;
create index contracts_archived_idx on contracts (archived_at desc, id)
  where archived_at is not null;

-- A Deal's or Contract's entry made by its Company's archive or restore points to the Company's
-- entry. Existing entries are only checked, never changed (ADR 0005).
alter table history_entries drop constraint history_entries_cascaded_from_check;

alter table history_entries add constraint history_entries_cascaded_from_check
  check (
    cascaded_from is null
    or contact_person_id is not null
    or interaction_id is not null
    or follow_up_id is not null
    or deal_id is not null
    or contract_id is not null
  );
