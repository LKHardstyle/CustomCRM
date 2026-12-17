-- Who won or lost a Deal, and when (#84). Every Deal there is now is open, so none has either.
-- A Deal is decided exactly when it is no longer open; winning comes with a later ticket.

alter table deals
  add column decided_by uuid references users (id) on delete restrict,
  add column decided_at timestamptz,
  add constraint deals_decided_check check (
    (state = 'open') = (decided_at is null) and (decided_at is null) = (decided_by is null)
  );

-- Won and lost Deals, most recently decided first.
create index deals_decided_idx on deals (decided_at desc, id) where decided_at is not null;
