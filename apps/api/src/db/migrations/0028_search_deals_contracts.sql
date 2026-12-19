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

-- ---------- Contracts ----------

-- No name. A partnership Contract's about and accomplishes: by prefix only. A sales or supplier
-- Contract has no text of its own: it is found by its lines' Products and Supplies. One with an
-- end date has ended (whether or not that day has come, as it can't be changed any more): it ranks
-- after running ones.
create function search_put_contract(k contracts) returns void
  language sql volatile
  begin atomic
    select search_put(
      'contract',
      k.id,
      k.company_id,
      null,
      concat_ws(' ', k.about, k.accomplishes),
      k.archived_at is not null,
      k.ends_on is not null
    );
  end;

create function search_contracts_trigger() returns trigger
  language plpgsql
  as $$
  begin
    if tg_op = 'DELETE' then
      delete from search_entries where kind = 'contract' and record_id = old.id;
      return old;
    end if;
    perform search_put_contract(new);
    return new;
  end;
  $$;

create trigger contracts_search
  after insert or update or delete on contracts
  for each row execute function search_contracts_trigger();

select search_put_contract(k) from contracts k;

-- ---------- Lines ----------

-- Search finds the Deals and Contracts with a line of a Product or Supply the query's first word
-- matches, from that Product's or Supply's row: these find their lines.
create index deal_lines_product_idx on deal_lines (product_id, deal_id);
create index contract_lines_product_idx on contract_lines (product_id, contract_id)
  where product_id is not null;
create index contract_lines_supply_idx on contract_lines (supply_id, contract_id)
  where supply_id is not null;
