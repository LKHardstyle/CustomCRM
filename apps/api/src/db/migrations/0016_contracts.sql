-- Contracts (#85): agreements between the Team and one Company (see GLOSSARY.md, Contract), with
-- their lines and their own History, and a Contract as the cause of a Relationship change in a
-- Company's History. Only sales Contracts are entered yet, but the tables have the columns of every
-- kind, so that supplier and partnership Contracts add no table. New tables, and new columns whose
-- existing rows get null. Nothing is ever deleted.

create table contracts (
  id                  uuid primary key default gen_random_uuid(),
  -- The Company it is with. It never changes.
  company_id          uuid not null references companies (id) on delete restrict,
  kind                text not null check (kind in ('sales', 'supplier', 'partnership')),
  -- Sales and supplier Contracts only: ongoing until its last line is removed, or one-time.
  term                text check (term in ('ongoing', 'one-time')),
  -- Calendar days with no time of day.
  starts_on           date not null,
  -- The day it ended: an ongoing Contract on the day its last line was removed, a partnership
  -- Contract on the day a User ended it. It doesn't run on that day.
  ends_on             date,
  -- One-time Contracts only: the last day it runs, from its start date and the one-time period at
  -- the moment it was entered or its start date was changed.
  runs_until          date,
  -- The Discount of a sales or supplier Contract: a percentage (up to two decimals) or an amount in
  -- the minor unit, or neither.
  discount_percent    numeric(5, 2) check (discount_percent > 0 and discount_percent <= 100),
  discount_amount     integer check (discount_amount > 0),
  -- Partnership Contracts only: what the partnership is about and what it accomplishes.
  about               text check (char_length(about) between 1 and 2000),
  accomplishes        text check (char_length(accomplishes) between 1 and 2000),
  -- A sales Contract made by winning a Deal: that Deal.
  deal_id             uuid references deals (id) on delete restrict,
  created_by          uuid not null references users (id) on delete restrict,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  version             integer not null default 1 check (version >= 1),
  constraint contracts_kind_term_check check ((kind = 'partnership') = (term is null)),
  constraint contracts_runs_until_check check ((term = 'one-time') = (runs_until is not null)),
  constraint contracts_dates_check check (ends_on >= starts_on and runs_until >= starts_on),
  constraint contracts_discount_check check (
    num_nonnulls(discount_percent, discount_amount) <= 1
    and (kind <> 'partnership' or num_nonnulls(discount_percent, discount_amount) = 0)
  ),
  constraint contracts_partnership_check check (
    (kind = 'partnership') = (about is not null) and (kind = 'partnership') = (accomplishes is not null)
  ),
  constraint contracts_deal_check check (deal_id is null or kind = 'sales')
);

-- A Company's Contracts, newest start first; and what the Relationships rules read.
create index contracts_company_idx on contracts (company_id, starts_on desc, id);
-- At most one Contract won from a Deal.
create unique index contracts_deal_key on contracts (deal_id) where deal_id is not null;

-- The lines of a sales or supplier Contract: one per Product (sales) or Supply (supplier), each with
-- a quantity and a price. A sales line keeps the price its Product had when it was added; a
-- Product retired later stays on it. The Supplies table comes with supplier Contracts, which add
-- the reference to it.
create table contract_lines (
  contract_id  uuid not null references contracts (id) on delete restrict,
  product_id   uuid references products (id) on delete restrict,
  supply_id    uuid,
  -- Where it is among the Contract's lines, from 1.
  position     integer not null check (position >= 1),
  quantity     numeric(12, 3) not null check (quantity > 0),
  -- In the minor unit of the configured currency.
  price        integer not null check (price >= 0),
  constraint contract_lines_item_check check (num_nonnulls(product_id, supply_id) = 1),
  constraint contract_lines_position_key unique (contract_id, position)
);

create unique index contract_lines_product_key on contract_lines (contract_id, product_id)
  where product_id is not null;
create unique index contract_lines_supply_key on contract_lines (contract_id, supply_id)
  where supply_id is not null;

-- A Contract's History, and a Contract as the cause of a change to a Company's Relationships. An
-- entry still belongs to exactly one record and has at most one cause. Existing entries are only
-- checked, never changed (ADR 0005).
alter table history_entries
  add column contract_id uuid references contracts (id) on delete restrict,
  -- The Contract whose change changed the Company's Relationships: only on a Company's entry.
  add column cause_contract_id uuid references contracts (id) on delete restrict;

alter table history_entries drop constraint history_entries_one_record_check;

alter table history_entries add constraint history_entries_one_record_check
  check (num_nonnulls(company_id, contact_person_id, interaction_id, follow_up_id, deal_id, contract_id) = 1);

alter table history_entries drop constraint history_entries_cause_check;

alter table history_entries add constraint history_entries_cause_check check (
  num_nonnulls(cause_deal_id, cause_contract_id) <= 1
  and (num_nonnulls(cause_deal_id, cause_contract_id) = 0 or company_id is not null)
);

create index history_entries_contract_idx on history_entries (contract_id, at desc, seq desc)
  where contract_id is not null;
