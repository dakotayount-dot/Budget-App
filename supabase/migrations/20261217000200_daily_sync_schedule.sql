create extension if not exists pg_cron;
create extension if not exists pg_net;
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table private.config (key text primary key, value text not null);
insert into private.config values ('cron_key', encode(gen_random_bytes(24), 'hex'));

-- Edge functions (service role) check the key through this function; clients can't.
create or replace function public.cron_key_ok(k text) returns boolean
language sql stable security definer set search_path = private as $$
  select exists(select 1 from private.config where key = 'cron_key' and value = k)
$$;
revoke execute on function public.cron_key_ok(text) from public, anon, authenticated;
grant execute on function public.cron_key_ok(text) to service_role;

-- Pull new transactions every morning at 6:00 AM Eastern (11:00 UTC).
select cron.schedule('daily-plaid-sync', '0 11 * * *', $$
  select net.http_post(
    url := 'https://odnxtxpayasxbgjiovax.supabase.co/functions/v1/plaid-sync',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-key',(select value from private.config where key='cron_key')),
    body := '{}'::jsonb, timeout_milliseconds := 120000)
$$);
