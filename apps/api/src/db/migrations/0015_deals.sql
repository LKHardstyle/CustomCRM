-- Deals (#83): attempts to sell Products to a Company (see GLOSSARY.md, Deal), with their Users,
-- their Product lines and their own History; the cause of a Relationship change in a Company's
-- History; and whether each Relationship was set by hand. New tables, and new columns whose
-- existing rows get the value that is true of them. Nothing is ever deleted.

create table deals (
  id                  uuid primary key default gen_random_uuid(),
  -- The Company it is with. It never changes.
  company_id          uuid not null references companies (id) on delete restrict,
  -- Trimmed, as the API accepts it.
  title               text not null check (char_length(title) between 1 and 200 and title = btrim(title)),
  -- A calendar day with no time of day.
  expected_close_on   date not null,
  -- Open, won or lost: exactly one. Winning and losing come with a later ticket.
  state               text not null default 'open' check (state in ('open', 'won', 'lost')),
  -- Where an open Deal stands, and only an open one. `on delete restrict`: a Stage an open Deal
  -- stands in can't be removed (see 0014_catalogue.sql).
  stage_id            uuid references stages (id) on delete restrict,
  -- The Discount: a percentage (up to two decimals) or an amount in the minor unit, or neither.
  discount_percent    numeric(5, 2) check (discount_percent > 0 and discount_percent <= 100),
  discount_amount     integer check (discount_amount > 0),
  created_by          uuid not null references users (id) on delete restrict,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  version             integer not null default 1 check (version >= 1),
  constraint deals_stage_check check ((state = 'open') = (stage_id is not null)),
  constraint deals_discount_check check (num_nonnulls(discount_percent, discount_amount) <= 1)
);

-- A Company's Deals, newest first.
create index deals_company_idx on deals (company_id, created_at desc, id);
-- Removing a Stage looks for the Deals that stand in it.
create index deals_stage_idx on deals (stage_id) where stage_id is not null;

-- The Users it is for: one or more (the API checks there is at least one). A User who is
-- Deactivated later stays named here.
create table deal_users (
  deal_id  uuid not null references deals (id) on delete restrict,
  user_id  uuid not null references users (id) on delete restrict,
  primary key (deal_id, user_id)
);

create index deal_users_user_idx on deal_users (user_id, deal_id);

-- Its lines: one or more (the API checks there is at least one), one per Product. A line keeps
-- the price its Product had when it was added; a Product retired later stays on it.
create table deal_lines (
  deal_id     uuid not null references deals (id) on delete restrict,
  product_id  uuid not null references products (id) on delete restrict,
  -- Where it is among the Deal's lines, from 1.
  position    integer not null check (position >= 1),
  quantity    numeric(12, 3) not null check (quantity > 0),
  -- In the minor unit of the configured currency.
  price       integer not null check (price >= 0),
  primary key (deal_id, product_id)
);

-- A Deal's History, and the cause of a change to a Company's Relationships. An entry still belongs
-- to exactly one record. Existing entries are only checked, never changed (ADR 0005), and the
-- append-only trigger of 0004_history.sql covers every row.
alter table history_entries
  add column deal_id uuid references deals (id) on delete restrict,
  -- The Deal whose change changed the Company's Relationships: only on a Company's entry.
  add column cause_deal_id uuid references deals (id) on delete restrict,
  add constraint history_entries_cause_check check (cause_deal_id is null or company_id is not null);

alter table history_entries drop constraint history_entries_one_record_check;

alter table history_entries add constraint history_entries_one_record_check
  check (num_nonnulls(company_id, contact_person_id, interaction_id, follow_up_id, deal_id) = 1);

create index history_entries_deal_idx on history_entries (deal_id, at desc, seq desc)
  where deal_id is not null;

-- Whether a Relationship was set by hand (true) or follows from the Company's Deals and Contracts
-- (false). Every Relationship there is now was set by hand.
alter table company_relationships add column set_by_hand boolean not null default true;
