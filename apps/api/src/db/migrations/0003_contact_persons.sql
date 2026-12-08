-- Contact persons: the people the team deals with at a Company (see GLOSSARY.md).
-- 0001 stored them as "employees"; this renames the table, its indexes and its
-- constraints. Rows, ids and versions are kept as they are.

alter table employees rename to contact_persons;

alter index employees_active_email_key rename to contact_persons_active_email_key;
alter index employees_company_idx rename to contact_persons_company_idx;

alter table contact_persons rename constraint employees_pkey to contact_persons_pkey;
alter table contact_persons rename constraint employees_company_id_fkey to contact_persons_company_id_fkey;
alter table contact_persons rename constraint employees_first_name_check to contact_persons_first_name_check;
alter table contact_persons rename constraint employees_last_name_check to contact_persons_last_name_check;
alter table contact_persons rename constraint employees_email_check to contact_persons_email_check;
alter table contact_persons rename constraint employees_phone_check to contact_persons_phone_check;
alter table contact_persons rename constraint employees_job_title_check to contact_persons_job_title_check;
alter table contact_persons rename constraint employees_version_check to contact_persons_version_check;
