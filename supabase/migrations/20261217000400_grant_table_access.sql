-- New Supabase projects don't expose tables to the API by default. Row-level security still limits every row to the person's household.
grant usage on schema public to authenticated;
grant select, update on households, members to authenticated;
grant select, insert, update, delete on accounts, transactions, budgets, rules, goals, settings, net_worth, push_subscriptions to authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant execute on function public.linked_banks() to authenticated;
