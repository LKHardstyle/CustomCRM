-- Search finds Products and Supplies (#100; ADR 0008): their rows in the search table, kept by
-- triggers, and filled for those that exist. Neither belongs to a Company, and neither is archived.

-- ---------- Products ----------

-- Name: by prefix and typo. A retired Product is finished: it ranks after active ones.
create function search_put_product(p products) returns void
  language sql volatile
  begin atomic
    select search_put('product', p.id, null, p.name, null, false, p.retired_at is not null);
  end;

create function search_products_trigger() returns trigger
  language plpgsql
  as $$
  begin
    if tg_op = 'DELETE' then
      delete from search_entries where kind = 'product' and record_id = old.id;
      return old;
    end if;
    perform search_put_product(new);
    return new;
  end;
  $$;

create trigger products_search
  after insert or update or delete on products
  for each row execute function search_products_trigger();

select search_put_product(p) from products p;

-- ---------- Supplies ----------

-- Every name of a Supply, primary name first, each matched by prefix and typo. They are joined
-- with the unit separator (U+001F), which the fold keeps and which is no letter or digit, so the
-- names stay apart: ranking compares the query with each name on its own (exactly one, or the
-- start of one), while matching sees the words of all of them.
create function search_names(names text[]) returns text
  language sql immutable parallel safe
  return array_to_string(names, chr(31));

-- A Supply's row, from its names. A merged Supply has none, since they moved to the Supply it was
-- merged into, so it has no row: only the one that stays is found by them.
create function search_refresh_supply(p_supply_id uuid) returns void
  language plpgsql volatile
  as $$
  declare
    names text[];
  begin
    select array_agg(n.name order by n.is_primary desc, lower(n.name), n.name)
      into names
      from supply_names n
      join supplies s on s.id = n.supply_id
      where n.supply_id = p_supply_id and s.merged_into is null;
    if names is null then
      delete from search_entries where kind = 'supply' and record_id = p_supply_id;
    else
      perform search_put('supply', p_supply_id, null, search_names(names), null, false, false);
    end if;
  end;
  $$;

-- Adding, renaming and removing a name, and moving names to another Supply in a merge.
create function search_supply_names_trigger() returns trigger
  language plpgsql
  as $$
  begin
    if tg_op in ('UPDATE', 'DELETE') then
      perform search_refresh_supply(old.supply_id);
    end if;
    if tg_op in ('INSERT', 'UPDATE') and (tg_op = 'INSERT' or new.supply_id <> old.supply_id) then
      perform search_refresh_supply(new.supply_id);
    end if;
    return null;
  end;
  $$;

create trigger supply_names_search
  after insert or update or delete on supply_names
  for each row execute function search_supply_names_trigger();

-- Merging a Supply into another.
create function search_supplies_trigger() returns trigger
  language plpgsql
  as $$
  begin
    if tg_op = 'DELETE' then
      delete from search_entries where kind = 'supply' and record_id = old.id;
      return null;
    end if;
    perform search_refresh_supply(new.id);
    return null;
  end;
  $$;

create trigger supplies_search
  after insert or update or delete on supplies
  for each row execute function search_supplies_trigger();

select search_refresh_supply(s.id) from supplies s;
