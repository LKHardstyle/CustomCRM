-- Search finds Users (#102; ADR 0008): by display name, with typos; never by email. A
-- Deactivated User is found too, ranked after active ones. Users belong to no Company and are
-- never archived.

create function search_put_user(u users) returns void
  language sql volatile
  begin atomic
    select search_put('user', u.id, null, u.display_name, null, false, u.deactivated_at is not null);
  end;

create function search_users_trigger() returns trigger
  language plpgsql
  as $$
  begin
    if tg_op = 'DELETE' then
      delete from search_entries where kind = 'user' and record_id = old.id;
      return old;
    end if;
    perform search_put_user(new);
    return new;
  end;
  $$;

create trigger users_search
  after insert or update or delete on users
  for each row execute function search_users_trigger();

select search_put_user(u) from users u;
