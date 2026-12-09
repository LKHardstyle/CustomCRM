-- Interactions: calls, meetings, emails and other contact with the Contact persons of a Company,
-- including attempts that reached nobody (see GLOSSARY.md). Nothing is ever deleted; archiving
-- Interactions comes in a later migration.

create table interactions (
  id           uuid primary key default gen_random_uuid(),
  -- The Company it took place with. It stays there when a Contact person moves to another one.
  company_id   uuid not null references companies (id) on delete restrict,
  -- The list is fixed: changing it is a code change (and a migration).
  kind         text not null check (kind in ('call', 'meeting', 'email', 'other')),
  direction    text not null check (direction in ('outgoing', 'incoming')),
  outcome      text not null check (outcome in ('reached', 'not-reached')),
  -- The exact moment it happened. The API refuses moments in the future by its own clock.
  happened_at  timestamptz not null,
  -- Trimmed plain text, as the API accepts it; null when there is none.
  summary      text check (
    summary is null or (char_length(summary) between 1 and 5000 and summary = btrim(summary))
  ),
  -- The User who logged it, who need not have taken part.
  logged_by    uuid not null references users (id) on delete restrict,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  version      integer not null default 1 check (version >= 1)
);

-- A Company's Interactions, newest first.
create index interactions_company_idx on interactions (company_id, happened_at desc, id);

-- The Contact persons it was with: one or more (the API checks there is at least one). A Contact
-- person who moves to another Company or is archived stays named here.
create table interaction_contact_persons (
  interaction_id     uuid not null references interactions (id) on delete restrict,
  contact_person_id  uuid not null references contact_persons (id) on delete restrict,
  primary key (interaction_id, contact_person_id)
);

create index interaction_contact_persons_contact_person_idx
  on interaction_contact_persons (contact_person_id, interaction_id);

-- The Users who took part: one or more (the API checks there is at least one). A User who is
-- Deactivated later stays named here.
create table interaction_users (
  interaction_id  uuid not null references interactions (id) on delete restrict,
  user_id         uuid not null references users (id) on delete restrict,
  primary key (interaction_id, user_id)
);

create index interaction_users_user_idx on interaction_users (user_id, interaction_id);
