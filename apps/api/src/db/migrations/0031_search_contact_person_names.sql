-- Search (#64, #97; ADR 0008): a Contact person's name is "first + last name, and last + first"
-- (#64's fields per kind). Migration 0029 stored only the first order, so "Gibbons Peter" matched
-- but didn't rank as the exact name. Both orders are now separate names (`search_names`, as a
-- Supply's), so either one typed out is the name exactly; then every Contact person's row is
-- written again.

-- Name: first + last name and last + first name, each by prefix and typo. Email, phone digits and
-- job title: by prefix only.
create or replace function search_put_contact_person(p contact_persons) returns void
  language sql volatile
  begin atomic
    select search_put(
      'contact-person',
      p.id,
      p.company_id,
      search_names(array[p.first_name || ' ' || p.last_name, p.last_name || ' ' || p.first_name]),
      concat_ws(' ', p.email, search_phone(p.phone), p.job_title),
      p.archived_at is not null,
      false
    );
  end;

select search_put_contact_person(p) from contact_persons p;
