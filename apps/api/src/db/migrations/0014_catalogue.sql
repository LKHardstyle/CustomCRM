-- The Catalogue (#82): the Products the Team sells, the Stages of the pipeline, and the one-time
-- period, all kept by Admins (see GLOSSARY.md, Product and Stage). New tables only.

-- A Product is never deleted, because past Deals and Contracts refer to it; it is retired instead.
create table products (
  id          uuid primary key default gen_random_uuid(),
  -- Trimmed, as the API accepts it.
  name        text not null check (char_length(name) between 1 and 200 and name = btrim(name)),
  -- In the minor unit of the configured currency.
  price       integer not null check (price >= 0),
  -- Set when retired. A retired Product can't be offered again; it is never un-retired.
  retired_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  version     integer not null default 1 check (version >= 1)
);

-- No two active Products share a name (case-insensitive); a retired one frees its name.
create unique index products_active_name_key on products (lower(name)) where retired_at is null;

-- The open Stages of the pipeline, in order. Won and Lost are outcomes, not Stages. Removing one is
-- a delete: whatever refers to it (an open Deal) must do so with `on delete restrict`, so that a
-- Stage in use can't be removed.
create table stages (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 100 and name = btrim(name)),
  -- 1, 2, 3, … with no gaps; checked at the end of each transaction, so that moving one Stage
  -- can shift the others.
  position    integer not null check (position >= 1),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  version     integer not null default 1 check (version >= 1),
  constraint stages_position_key unique (position) deferrable initially deferred
);

create unique index stages_name_key on stages (lower(name));

-- A starting list, which Admins then change.
insert into stages (name, position) values
  ('Qualified', 1),
  ('Proposal', 2),
  ('Negotiation', 3);

-- Settings Admins keep: exactly one row.
create table settings (
  id                      boolean primary key default true check (id),
  -- How long a one-time Contract counts as running after it starts.
  one_time_period_months  integer not null check (one_time_period_months between 1 and 120),
  updated_at              timestamptz not null default now()
);

insert into settings (one_time_period_months) values (12);
