-- Search (#64, #97; ADR 0008): Contact persons. Their trigger keeps their row in the search table
-- current through every write, including their Company's archiving and restoring cascades and a
-- move to another Company; then every existing Contact person gets their row.

-- A phone number as it is searched: its digits only, as one word, so "+49 (30) 12-34" is
-- "49301234" and is found by "+49 30 1234".
create function search_phone(phone text) returns text
  language sql immutable parallel safe
  return regexp_replace(phone, '[^0-9]+', '', 'g');

-- Name: first and last name, by prefix and typo, in either order (every query word only has to
-- start a word of it). Email, phone digits and job title: by prefix only.
create function search_put_contact_person(p contact_persons) returns void
  language sql volatile
  begin atomic
    select search_put(
      'contact_person',
      p.id,
      p.company_id,
      p.first_name || ' ' || p.last_name,
      concat_ws(' ', p.email, search_phone(p.phone), p.job_title),
      p.archived_at is not null,
      false
    );
  end;

create function search_contact_persons_trigger() returns trigger
  language plpgsql
  as $$
  begin
    if tg_op = 'DELETE' then
      delete from search_entries where kind = 'contact_person' and record_id = old.id;
      return old;
    end if;
    perform search_put_contact_person(new);
    return new;
  end;
  $$;

create trigger contact_persons_search
  after insert or update or delete on contact_persons
  for each row execute function search_contact_persons_trigger();

select search_put_contact_person(p) from contact_persons p;
