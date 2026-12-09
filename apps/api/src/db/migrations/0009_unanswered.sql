-- Unanswered (see GLOSSARY.md): worked out from the Interactions, never stored, except that a User
-- who took part can mark an Interaction answered by hand, for a reply that wasn't logged.

alter table interactions
  add column marked_answered boolean not null default false;
