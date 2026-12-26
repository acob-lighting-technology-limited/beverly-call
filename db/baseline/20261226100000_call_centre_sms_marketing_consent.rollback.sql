begin;
alter table call_centre.contacts drop column if exists sms_marketing_opt_in, drop column if exists sms_opt_in_at;
commit;
