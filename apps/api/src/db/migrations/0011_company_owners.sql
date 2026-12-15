-- Owners (see GLOSSARY.md, Owner; ADR 0006): the Users who look after a Company. A Company has
-- none, one or several, all equal. Existing Companies start with none, and no History is invented
-- for them.

create table company_owners (
  company_id  uuid not null references companies (id) on delete restrict,
  -- Only active Users are made Owners (the API checks it). A User Deactivated later stays one,
  -- marked as such, until someone removes them.
  user_id     uuid not null references users (id) on delete restrict,
  primary key (company_id, user_id)
);

-- A User's Companies, for the powers Owners have over them (ADR 0006).
create index company_owners_user_idx on company_owners (user_id, company_id);
