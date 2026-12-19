-- Search finds Interactions (#98; ADR 0008, migration 0024): by word prefix in their summary,
-- never by typo, as they have no name or title. Of equal matches, the newest comes first, so
-- their rows keep the moment each happened as a sort key.

alter table search_entries
  -- When an Interaction happened, its sort key: newest first. Null for every other kind.
  add column happened_at timestamptz;

-- An Interaction without a summary has no text to be found by, and so no row.
create function search_put_interaction(i interactions) returns void
  language sql volatile
  begin atomic
    delete from search_entries
    where i.summary is null and kind = 'interaction' and record_id = i.id;
    select search_put('interaction', i.id, i.company_id, null, i.summary, i.archived_at is not null, false)
    where i.summary is not null;
    update search_entries set happened_at = i.happened_at
    where i.summary is not null and kind = 'interaction' and record_id = i.id;
  end;

create function search_interactions_trigger() returns trigger
  language plpgsql
  as $$
  begin
    if tg_op = 'DELETE' then
      delete from search_entries where kind = 'interaction' and record_id = old.id;
      return old;
    end if;
    perform search_put_interaction(new);
    return new;
  end;
  $$;

create trigger interactions_search
  after insert or update or delete on interactions
  for each row execute function search_interactions_trigger();

select search_put_interaction(i) from interactions i;
