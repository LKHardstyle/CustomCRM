-- History entries the CRM itself writes (#90): the expiry sweep changes a Company's Relationships
-- when only time has passed, so no User made the change. Such an entry has no User. Only that kind
-- of entry may go without one: a Company's edit with a Deal or Contract as its cause. Existing
-- entries all have a User, so the check holds for them; none is changed (ADR 0005).

alter table history_entries alter column user_id drop not null;

alter table history_entries add constraint history_entries_crm_author_check check (
  user_id is not null
  or (company_id is not null and kind = 'edited' and num_nonnulls(cause_deal_id, cause_contract_id) = 1)
);
