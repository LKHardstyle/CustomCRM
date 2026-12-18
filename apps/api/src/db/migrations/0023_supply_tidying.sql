-- Tidying Supplies (#88): a Supply's own History, and a Supply merged into another. New columns,
-- whose existing rows get null; existing History entries are only checked, never changed (ADR 0005).

-- A Supply merged into another keeps its row, because its History refers to it, but has no names
-- and no Contract lines any more: they all moved to the Supply it was merged into.
alter table supplies
  add column merged_into uuid references supplies (id) on delete restrict,
  add constraint supplies_merged_into_check check (merged_into <> id);

-- A Supply's History. An entry still belongs to exactly one record.
alter table history_entries
  add column supply_id uuid references supplies (id) on delete restrict;

alter table history_entries drop constraint history_entries_one_record_check;

alter table history_entries add constraint history_entries_one_record_check check (
  num_nonnulls(company_id, contact_person_id, interaction_id, follow_up_id, deal_id, contract_id, supply_id) = 1
);

create index history_entries_supply_idx on history_entries (supply_id, at desc, seq desc)
  where supply_id is not null;
