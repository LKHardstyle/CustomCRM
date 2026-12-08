-- History: every change made to a Company or Contact person (see GLOSSARY.md).
-- History starts empty: no entries are invented for changes made before this migration.

-- Every archived Contact person was archived either on their own or along with their Company.
alter table contact_persons add column archived_along_with_company boolean;

-- Before this migration nothing recorded it. A Company's archive ran in one transaction, so a
-- Contact person archived along with their Company has exactly the Company's archived_at.
update contact_persons cp
set archived_along_with_company = exists (
  select 1 from companies c where c.id = cp.company_id and c.archived_at = cp.archived_at
)
where cp.archived_at is not null;

alter table contact_persons add constraint contact_persons_archived_along_check
  check ((archived_at is null) = (archived_along_with_company is null));

create table history_entries (
  id                 uuid primary key default gen_random_uuid(),
  -- Insertion order, to order the entries of one transaction (which share their time).
  seq                bigint generated always as identity,
  -- The record the change was made to: exactly one of the two.
  company_id         uuid references companies (id) on delete restrict,
  contact_person_id  uuid references contact_persons (id) on delete restrict,
  kind               text not null check (kind in ('created', 'edited', 'moved', 'archived')),
  user_id            uuid not null references users (id) on delete restrict,
  at                 timestamptz not null default now(),
  -- [{ "field": "city", "old": "Berlin", "new": "Hamburg" }, ...], fields named as in the API.
  changes            jsonb not null default '[]' check (jsonb_typeof(changes) = 'array'),
  -- A Contact person's entry made by their Company's archive points to the Company's entry.
  cascaded_from      uuid references history_entries (id) on delete restrict,
  check ((company_id is null) <> (contact_person_id is null)),
  check (cascaded_from is null or contact_person_id is not null)
);

create index history_entries_company_idx on history_entries (company_id, at desc, seq desc)
  where company_id is not null;
create index history_entries_contact_person_idx on history_entries (contact_person_id, at desc, seq desc)
  where contact_person_id is not null;
create index history_entries_cascaded_from_idx on history_entries (cascaded_from)
  where cascaded_from is not null;

-- History is append-only (ADR 0005): nobody may change or remove an entry, Admins included.
-- This trigger does not fire on TRUNCATE, which the API tests use to empty the database between
-- tests. That is not a hole in the promise: the app never truncates, and the tests own their
-- throwaway schema.
create function history_entries_refuse_change() returns trigger
language plpgsql as $$
begin
  raise exception 'History entries cannot be changed or removed (ADR 0005)'
    using errcode = 'insufficient_privilege';
end;
$$;

create trigger history_entries_append_only
  before update or delete on history_entries
  for each row execute function history_entries_refuse_change();
