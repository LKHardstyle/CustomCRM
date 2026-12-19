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
