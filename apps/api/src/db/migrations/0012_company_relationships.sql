-- Relationships (see GLOSSARY.md, Relationship): what a Company is to the Team. A Company has any
-- number, none included. Existing Companies start with none, and no History is invented for them.

create table company_relationships (
  company_id       uuid not null references companies (id) on delete restrict,
  relationship     text not null check (relationship in (
    'prospect', 'customer', 'former-customer', 'partner', 'supplier', 'former-supplier'
  )),
  -- A Company is at most one of Prospect, Customer and Former customer, and at most one of
  -- Supplier and Former supplier (the API refuses anything else with 400). Partner combines with
  -- anything.
  exclusive_group  text not null generated always as (
    case relationship
      when 'prospect' then 'customer'
      when 'customer' then 'customer'
      when 'former-customer' then 'customer'
      when 'supplier' then 'supplier'
      when 'former-supplier' then 'supplier'
      else relationship
    end
  ) stored,
  primary key (company_id, relationship),
  unique (company_id, exclusive_group)
);
