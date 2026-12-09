-- History for Interactions (see GLOSSARY.md, History): who logged an Interaction, and who changed
-- what since. An entry still belongs to exactly one record, now a Company, a Contact person or an
-- Interaction. Existing entries are only checked, never changed (ADR 0005), and the append-only
-- trigger of 0004_history.sql covers the new entries as it covers every row of the table.
-- Interactions logged before this migration have no created entry: none is invented.

alter table history_entries
  add column interaction_id uuid references interactions (id) on delete restrict;

-- 0004_history.sql left this check unnamed: "exactly one of company_id and contact_person_id".
alter table history_entries drop constraint history_entries_check;

alter table history_entries add constraint history_entries_one_record_check
  check (num_nonnulls(company_id, contact_person_id, interaction_id) = 1);

create index history_entries_interaction_idx on history_entries (interaction_id, at desc, seq desc)
  where interaction_id is not null;
