begin;
drop table if exists call_centre.sms_recipients;
drop table if exists call_centre.sms_campaigns;
drop table if exists call_centre.contact_categories;
alter table call_centre.contacts drop column if exists categories, drop column if exists station_id, drop column if exists sms_opt_out;
commit;
