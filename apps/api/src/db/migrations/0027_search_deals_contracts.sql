-- Search finds Deals and Contracts (#101; ADR 0008): their rows in the search table, kept by
-- triggers, and filled for those that exist. The names of the Products and Supplies on their lines
-- are never stored here: Search joins them when it searches, so renaming a Product or merging a
-- Supply rewrites none of these rows.

-- ---------- Deals ----------

-- Title: by prefix and typo. A won or lost Deal is finished: it ranks after open ones.
create function search_put_deal(d deals) returns void
  language sql volatile
  begin atomic
    select search_put(
      'deal', d.id, d.company_id, d.title, null, d.archived_at is not null, d.state <> 'open'
    );
  end;

create function search_deals_trigger() returns trigger
  language plpgsql
  as $$
  begin
    if tg_op = 'DELETE' then
      delete from search_entries where kind = 'deal' and record_id = old.id;
      return old;
    end if;
    perform search_put_deal(new);
    return new;
  end;
  $$;

create trigger deals_search
  after insert or update or delete on deals
  for each row execute function search_deals_trigger();

select search_put_deal(d) from deals d;
