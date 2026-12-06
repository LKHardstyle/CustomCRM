-- Contacts: companies and the people (employees) who work for them.
-- A person works for exactly one company. Records are archived, never deleted.

create table companies (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (char_length(name) between 1 and 200 and name = btrim(name)),
  legal_name    text check (char_length(legal_name) between 1 and 200),
  vat_id        text check (vat_id ~ '^[A-Z0-9]{4,20}$'),
  website       text check (char_length(website) <= 2048 and website ~ '^https?://'),
  street        text check (char_length(street) between 1 and 200),
  postal_code   text check (char_length(postal_code) between 1 and 20),
  city          text check (char_length(city) between 1 and 100),
  country_code  text check (country_code ~ '^[A-Z]{2}$'),
  archived_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  version       integer not null default 1 check (version >= 1)
);

-- No two active companies may share a name (case-insensitive).
create unique index companies_active_name_key
  on companies (lower(name)) where archived_at is null;

create index companies_name_idx on companies (lower(name), id) where archived_at is null;

create table employees (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references companies (id) on delete restrict,
  first_name   text not null check (char_length(first_name) between 1 and 100 and first_name = btrim(first_name)),
  last_name    text not null check (char_length(last_name) between 1 and 100 and last_name = btrim(last_name)),
  email        text check (char_length(email) <= 254 and email = lower(email) and email like '%_@_%'),
  phone        text check (phone ~ '^[0-9+()/ -]{3,40}$'),
  job_title    text check (char_length(job_title) between 1 and 200),
  archived_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  version      integer not null default 1 check (version >= 1)
);

-- An email address identifies at most one active person.
create unique index employees_active_email_key
  on employees (email) where archived_at is null and email is not null;

create index employees_company_idx
  on employees (company_id, lower(last_name), lower(first_name), id) where archived_at is null;
