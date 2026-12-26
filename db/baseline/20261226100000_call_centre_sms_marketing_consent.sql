-- Marketing texts may only go to people who agreed to receive them (NCC VAS framework, opt-in list).
-- Adds two columns to call_centre.contacts. Nobody is marked as agreed. No existing data is changed or removed.
begin;

alter table call_centre.contacts
  add column if not exists sms_marketing_opt_in boolean not null default false,
  add column if not exists sms_opt_in_at timestamptz;

commit;
