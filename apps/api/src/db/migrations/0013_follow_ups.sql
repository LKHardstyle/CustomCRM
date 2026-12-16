-- Follow-ups: the next contact the Team plans with a Company (see GLOSSARY.md, Follow-up), with
-- the Users it is for, some of the Company's Contact persons, and its own History. New tables
-- only: there were no Follow-ups before, so nothing is invented. Nothing is ever deleted.

create table follow_ups (
  id                           uuid primary key default gen_random_uuid(),
  -- The Company it is planned with. It never changes.
  company_id                   uuid not null references companies (id) on delete restrict,
  -- Trimmed plain text, as the API accepts it.
  description                  text not null check (
    char_length(description) between 1 and 500 and description = btrim(description)
  ),
  -- A calendar day with no time of day: "today" and "overdue" follow whoever is looking.
  due_on                       date not null,
  -- The Interaction it came after, for context only. It stays when that Interaction is archived.
  interaction_id               uuid references interactions (id) on delete restrict,
  created_by                   uuid not null references users (id) on delete restrict,
  -- Done, by hand: who marked it and when, both set or both null.
  done_at                      timestamptz,
  done_by                      uuid references users (id) on delete restrict,
  -- Set when archived: on its own (false) or along with its Company (true), as for Interactions.
  archived_at                  timestamptz,
  archived_along_with_company  boolean,
  created_at                   timestamptz not null default now(),
  updated_at                   timestamptz not null default now(),
  version                      integer not null default 1 check (version >= 1),
  constraint follow_ups_done_check check ((done_at is null) = (done_by is null)),
  constraint follow_ups_archived_along_check
    check ((archived_at is null) = (archived_along_with_company is null))
);

-- A Company's Follow-ups, oldest due first.
create index follow_ups_company_idx on follow_ups (company_id, due_on, id);
create index follow_ups_interaction_idx on follow_ups (interaction_id) where interaction_id is not null;
-- The Archived view lists them most recently archived first.
create index follow_ups_archived_idx on follow_ups (archived_at desc, id)
  where archived_at is not null;

-- Its Contact persons: none, one or several. One who moves or is archived stays named here.
create table follow_up_contact_persons (
  follow_up_id       uuid not null references follow_ups (id) on delete restrict,
  contact_person_id  uuid not null references contact_persons (id) on delete restrict,
  primary key (follow_up_id, contact_person_id)
);

create index follow_up_contact_persons_contact_person_idx
  on follow_up_contact_persons (contact_person_id, follow_up_id);

-- The Users it is for: one or more (the API checks there is at least one). A User who is
-- Deactivated later stays named here.
create table follow_up_users (
  follow_up_id  uuid not null references follow_ups (id) on delete restrict,
  user_id       uuid not null references users (id) on delete restrict,
  primary key (follow_up_id, user_id)
);

create index follow_up_users_user_idx on follow_up_users (user_id, follow_up_id);

-- A Follow-up's History. An entry still belongs to exactly one record, and one made by its
-- Company's archive or restore points to the Company's entry. Existing entries are only checked,
-- never changed (ADR 0005), and the append-only trigger of 0004_history.sql covers every row.
alter table history_entries
  add column follow_up_id uuid references follow_ups (id) on delete restrict;

alter table history_entries drop constraint history_entries_one_record_check;

alter table history_entries add constraint history_entries_one_record_check
  check (num_nonnulls(company_id, contact_person_id, interaction_id, follow_up_id) = 1);

alter table history_entries drop constraint history_entries_cascaded_from_check;

alter table history_entries add constraint history_entries_cascaded_from_check
  check (
    cascaded_from is null
    or contact_person_id is not null
    or interaction_id is not null
    or follow_up_id is not null
  );

create index history_entries_follow_up_idx on history_entries (follow_up_id, at desc, seq desc)
  where follow_up_id is not null;
