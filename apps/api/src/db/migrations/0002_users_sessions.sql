-- Access: Users and their server-side sessions.
-- A User is identified by their Entra object ID, never by email. Users are never deleted:
-- a User who loses access is Deactivated, so their name can stay attached to past work.

create table users (
  id               uuid primary key default gen_random_uuid(),
  entra_object_id  text not null unique check (char_length(entra_object_id) between 1 and 128),
  display_name     text not null check (char_length(display_name) between 1 and 200),
  email            text not null check (char_length(email) <= 254 and email = lower(email) and email like '%_@_%'),
  role             text not null check (role in ('member', 'admin')),
  deactivated_at   timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- Only a SHA-256 hash of the session ID is stored, so a leaked table cannot be replayed
-- as cookies. A User may have any number of sessions (devices, browsers).
create table sessions (
  id_hash                  bytea primary key check (octet_length(id_hash) = 32),
  user_id                  uuid not null references users (id) on delete restrict,
  -- The Entra refresh token, encrypted at rest. Empty for development sign-ins.
  refresh_token_encrypted  bytea,
  created_at               timestamptz not null default now(),
  last_activity_at         timestamptz not null default now(),
  last_recheck_at          timestamptz not null default now()
);

create index sessions_user_idx on sessions (user_id);
