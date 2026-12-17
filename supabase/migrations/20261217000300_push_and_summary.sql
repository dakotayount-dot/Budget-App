-- VAPID keys for web push live in private.config (vapid_public, vapid_private); they were inserted
-- directly in the database rather than committed here.
create or replace function public.private_config(k text) returns text
language sql stable security definer set search_path = private as $$
  select value from private.config where key = k
$$;
revoke execute on function public.private_config(text) from public, anon, authenticated;
grant execute on function public.private_config(text) to service_role;

-- Morning summary at 7:00 AM Eastern (12:00 UTC), an hour after the bank sync.
select cron.schedule('daily-summary', '0 12 * * *', $$
  select net.http_post(
    url := 'https://odnxtxpayasxbgjiovax.supabase.co/functions/v1/daily-summary',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-key',(select value from private.config where key='cron_key')),
    body := '{}'::jsonb, timeout_milliseconds := 60000)
$$);
