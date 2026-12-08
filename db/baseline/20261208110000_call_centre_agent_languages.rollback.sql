begin;
delete from call_centre.settings where key = 'agent_languages';
alter table call_centre.settings drop constraint if exists settings_key_check;
alter table call_centre.settings add constraint settings_key_check
  check (key in ('alert_limits', 'call_flow', 'saved_replies', 'outages', 'shift_policy'));
commit;
