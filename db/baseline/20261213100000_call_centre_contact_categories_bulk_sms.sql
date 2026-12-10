-- Contact categories (a contact can have several; editable in the app), mini grid stations, SMS opt-out, and bulk SMS.
-- Adds three columns to call_centre.contacts and three new tables. No existing data is changed or removed.
begin;

alter table call_centre.contacts
  add column if not exists categories  text[] not null default '{}',
  add column if not exists station_id  text check (char_length(station_id) <= 80),
  add column if not exists sms_opt_out boolean not null default false;
create index if not exists cc_contacts_categories on call_centre.contacts using gin (categories);
create index if not exists cc_contacts_station on call_centre.contacts (station_id);

create table if not exists call_centre.contact_categories (
  id         text primary key check (id ~ '^[a-z0-9_]{1,40}$'),
  label      text not null check (char_length(label) between 1 and 60),
  -- Contacts in this category are also filed under a Beverly station.
  by_station boolean not null default false,
  position   int not null default 100,
  created_at timestamptz not null default now()
);
create unique index if not exists cc_contact_categories_label on call_centre.contact_categories (lower(label));
-- ACOB's services as named on acoblighting.com, plus the groups the call desk also keeps.
insert into call_centre.contact_categories (id, label, by_station, position) values
  ('mini_grid',    'Rural mini-grid',                  true,  10),
  ('shs',          'Solar home system',                false, 20),
  ('ci_solar',     'Commercial and industrial solar',  false, 30),
  ('healthcare',   'Healthcare solarization',          false, 40),
  ('pue',          'Productive use of energy',         false, 50),
  ('energy_audit', 'Energy auditing',                  false, 60),
  ('street_light', 'Smart street lighting',            false, 70),
  ('om',           'Operations and maintenance',       false, 80),
  ('partner',      'Vendors and partners',             false, 90),
  ('staff',        'Staff',                            false, 100)
on conflict (id) do nothing;

create table if not exists call_centre.sms_campaigns (
  id              uuid primary key default gen_random_uuid(),
  title           text not null check (char_length(title) between 1 and 80),
  body            text not null check (char_length(body) between 1 and 480),
  audience        jsonb not null,
  status          text not null default 'sending' check (status in ('sending', 'done', 'cancelled')),
  created_by      text not null,
  created_by_name text not null,
  created_at      timestamptz not null default now(),
  finished_at     timestamptz
);

create table if not exists call_centre.sms_recipients (
  id           uuid primary key default gen_random_uuid(),
  campaign_id  uuid not null references call_centre.sms_campaigns (id) on delete cascade,
  phone        text not null,
  phone_tail   text not null,
  name         text,
  status       text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'skipped', 'cancelled')),
  provider_ref text,
  error        text,
  sent_at      timestamptz,
  unique (campaign_id, phone_tail)
);
create index if not exists cc_sms_recipients_status on call_centre.sms_recipients (campaign_id, status);

alter table call_centre.contact_categories enable row level security;
drop policy if exists cc_contact_categories_api on call_centre.contact_categories;
create policy cc_contact_categories_api on call_centre.contact_categories for all to beverly_call_api using (true) with check (true);
revoke all on call_centre.contact_categories from anon, authenticated, public;
grant select, insert, update, delete on call_centre.contact_categories to beverly_call_api;

alter table call_centre.sms_campaigns enable row level security;
alter table call_centre.sms_recipients enable row level security;
drop policy if exists cc_sms_campaigns_api on call_centre.sms_campaigns;
create policy cc_sms_campaigns_api on call_centre.sms_campaigns for all to beverly_call_api using (true) with check (true);
drop policy if exists cc_sms_recipients_api on call_centre.sms_recipients;
create policy cc_sms_recipients_api on call_centre.sms_recipients for all to beverly_call_api using (true) with check (true);
revoke all on call_centre.sms_campaigns, call_centre.sms_recipients from anon, authenticated, public;
-- A record of what was sent: it can be added to and updated, never deleted by the app.
grant select, insert, update on call_centre.sms_campaigns, call_centre.sms_recipients to beverly_call_api;

commit;
