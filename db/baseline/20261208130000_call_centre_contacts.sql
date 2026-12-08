-- Shared company contact book for Beverly Call. New table only; no existing data changes.
begin;
create table if not exists call_centre.contacts (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (char_length(name) between 1 and 80),
  phone        text not null,
  phone_tail   text not null unique,
  organisation text,
  note         text check (char_length(note) <= 500),
  created_by   text not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
alter table call_centre.contacts enable row level security;
drop policy if exists cc_contacts_api on call_centre.contacts;
create policy cc_contacts_api on call_centre.contacts for all to beverly_call_api using (true) with check (true);
revoke all on call_centre.contacts from anon, authenticated, public;
grant select, insert, update, delete on call_centre.contacts to beverly_call_api;
commit;
