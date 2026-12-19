-- Search (#64, #96; ADR 0008): one search table with a row per searchable record, holding its text
-- already folded, kept current by triggers on the source tables. This migration adds Companies;
-- each further kind adds its trigger and fills its rows in a migration of its own.

-- Installed in `public`, whatever the search path, so every schema of the database finds them
-- there. Their functions, operators and operator classes are therefore always named with
-- `public.`.
create extension if not exists unaccent schema public;
create extension if not exists pg_trgm schema public;

-- The fold, applied to stored text and to queries alike: lowercase, strip accents (ü → u,
-- ß → ss), then ae, oe and ue → a, o and u, so "Müller", "Mueller" and "Muller" are equal.
-- Whitespace is collapsed. `unaccent` is only STABLE, so the fold is too: its result is stored,
-- never computed in an index or a generated column.
create function search_fold(value text) returns text
  language sql stable parallel safe
  return btrim(regexp_replace(
    replace(replace(replace(
      public.unaccent('public.unaccent'::regdictionary, lower(value)),
      'ae', 'a'), 'oe', 'o'), 'ue', 'u'),
    '\s+', ' ', 'g'));

-- The words of folded text: every run of letters and digits is a word, so "initech.de" is
-- "initech" and "de", and "Globex-Supplies" is "globex" and "supplies". Queries are split the
-- same way.
create function search_words(folded text) returns tsvector
  language sql immutable parallel safe
  return to_tsvector('simple'::regconfig, regexp_replace(folded, '[^[:alnum:]]+', ' ', 'g'));

create table search_entries (
  -- What the record is, such as 'company', and its id in its own table.
  kind text not null,
  record_id uuid not null,
  -- The Company the record belongs to; null for a Company itself.
  company_id uuid references companies (id) on delete cascade,
  -- Folded name or title: matched by word prefix and by typo. Empty for kinds without one.
  name_text text not null,
  -- Folded other text: matched by word prefix only.
  other_text text not null,
  archived boolean not null,
  -- Done, Won, Lost, Ended, Retired or Deactivated: ranked after open records.
  finished boolean not null default false,
  words tsvector generated always as (search_words(name_text || ' ' || other_text)) stored,
  primary key (kind, record_id)
);

create index search_entries_words_idx on search_entries using gin (words);
create index search_entries_name_trgm_idx on search_entries using gin (name_text public.gin_trgm_ops);

-- Writes a record's row, folding its text. Every kind's trigger calls this.
create function search_put(
  p_kind text,
  p_record_id uuid,
  p_company_id uuid,
  p_name text,
  p_other text,
  p_archived boolean,
  p_finished boolean
) returns void
  language sql volatile
  begin atomic
    insert into search_entries (kind, record_id, company_id, name_text, other_text, archived, finished)
    values (
      p_kind,
      p_record_id,
      p_company_id,
      coalesce(search_fold(p_name), ''),
      coalesce(search_fold(p_other), ''),
      p_archived,
      p_finished
    )
    on conflict (kind, record_id) do update set
      company_id = excluded.company_id,
      name_text = excluded.name_text,
      other_text = excluded.other_text,
      archived = excluded.archived,
      finished = excluded.finished;
  end;

-- ---------- Companies ----------

-- A Company's website as it is searched: without its scheme, `www.` and a trailing slash.
create function search_website(website text) returns text
  language sql immutable parallel safe
  return regexp_replace(regexp_replace(website, '^https?://(www\.)?', '', 'i'), '/+$', '');

-- Name: by prefix and typo. Legal name, city, VAT ID and website: by prefix only.
create function search_put_company(c companies) returns void
  language sql volatile
  begin atomic
    select search_put(
      'company',
      c.id,
      null,
      c.name,
      concat_ws(' ', c.legal_name, c.city, c.vat_id, search_website(c.website)),
      c.archived_at is not null,
      false
    );
  end;

create function search_companies_trigger() returns trigger
  language plpgsql
  as $$
  begin
    if tg_op = 'DELETE' then
      delete from search_entries where kind = 'company' and record_id = old.id;
      return old;
    end if;
    perform search_put_company(new);
    return new;
  end;
  $$;

create trigger companies_search
  after insert or update or delete on companies
  for each row execute function search_companies_trigger();

select search_put_company(c) from companies c;
