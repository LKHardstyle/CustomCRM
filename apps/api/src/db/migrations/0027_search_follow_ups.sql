-- Search finds Follow-ups (#99; ADR 0008) by their description, word prefix only: they have no
-- name or title. Done ones are finished. Within a rank tier they come by due day, earliest first.

-- A Follow-up's due day, its sort key within a tier. Null for every other kind.
alter table search_entries add column due_on date;

create function search_put_follow_up(f follow_ups) returns void
  language sql volatile
  begin atomic
    select search_put(
      'follow-up',
      f.id,
      f.company_id,
      null,
      f.description,
      f.archived_at is not null,
      f.done_at is not null
    );
    update search_entries set due_on = f.due_on where kind = 'follow-up' and record_id = f.id;
  end;

-- Follow-ups are never deleted, but a row must not outlive its record if one ever is.
create function search_follow_ups_trigger() returns trigger
  language plpgsql
  as $$
  begin
    if tg_op = 'DELETE' then
      delete from search_entries where kind = 'follow-up' and record_id = old.id;
      return old;
    end if;
    perform search_put_follow_up(new);
    return new;
  end;
  $$;

create trigger follow_ups_search
  after insert or update or delete on follow_ups
  for each row execute function search_follow_ups_trigger();

select search_put_follow_up(f) from follow_ups f;
