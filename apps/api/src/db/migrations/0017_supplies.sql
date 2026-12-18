-- Supplies (#87): what the Team buys from its Suppliers (see GLOSSARY.md, Supply), from a shared
-- list in which one Supply can have several names, and the reference from a supplier Contract's
-- lines to them. New tables, and a foreign key on a column no row has filled yet.

-- A Supply has no price of its own: each supplier Contract line carries the price agreed with that
-- Supplier. It is never deleted, because Contract lines refer to it.
create table supplies (
  id          uuid primary key default gen_random_uuid(),
  -- What one of it is, so that quantities compare across Suppliers: "piece", "kg", "licence".
  unit        text not null check (char_length(unit) between 1 and 50 and unit = btrim(unit)),
  created_by  uuid not null references users (id) on delete restrict,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  version     integer not null default 1 check (version >= 1)
);

-- Every name of a Supply: exactly one primary name, and any number of others. All of them share
-- one index, so that no name belongs to two Supplies or twice to one, compared case-insensitively
-- (names are stored trimmed).
create table supply_names (
  supply_id   uuid not null references supplies (id) on delete restrict,
  name        text not null check (char_length(name) between 1 and 200 and name = btrim(name)),
  is_primary  boolean not null,
  created_at  timestamptz not null default now()
);

create unique index supply_names_name_key on supply_names (lower(name));
create unique index supply_names_primary_key on supply_names (supply_id) where is_primary;
create index supply_names_supply_idx on supply_names (supply_id);

-- A supplier Contract's line refers to its Supply. 0016_contracts.sql added the column without
-- the reference, since no table of Supplies existed yet.
alter table contract_lines
  add constraint contract_lines_supply_id_fkey
  foreign key (supply_id) references supplies (id) on delete restrict;
