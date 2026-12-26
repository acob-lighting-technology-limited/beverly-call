-- Admin-edited phone menu (messages, languages, opening hours), kept in call_centre.settings.
-- Only widens the allowed setting names. No data is changed.
begin;
alter table call_centre.settings drop constraint if exists settings_key_check;
alter table call_centre.settings add constraint settings_key_check
  check (key in ('alert_limits', 'call_flow', 'saved_replies', 'outages', 'shift_policy', 'agent_languages', 'call_back', 'phone_menu'));
commit;
