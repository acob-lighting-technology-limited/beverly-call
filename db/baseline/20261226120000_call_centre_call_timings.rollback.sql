begin;
alter table call_centre.calls
  drop column if exists menu_done_at,
  drop column if exists queued_at,
  drop column if exists queue_left_at,
  drop column if exists rang_at,
  drop column if exists connected_at;
commit;
