-- Shared household budget: schema and row-level security.
-- Every row belongs to a household; a signed-in user can only see rows of households they are a member of.

create extension if not exists pgcrypto;

create table households (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Our household',
  invite_code text unique not null default upper(substr(md5(gen_random_uuid()::text), 1, 8)),
  created_at timestamptz not null default now()
);

create table members (
  household_id uuid not null references households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null,
  allowance numeric not null default 150,          -- personal spending money per month
  primary key (household_id, user_id)
);
create unique index members_one_household on members(user_id);

-- Helper used by every policy: the caller's household.
create or replace function my_household() returns uuid
language sql stable security definer set search_path = public as $$
  select household_id from members where user_id = auth.uid()
$$;

-- Bank logins connected through Plaid. The access token never leaves the server:
-- no policy grants clients access to this table; only edge functions (service role) read it.
create table plaid_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id) on delete cascade,
  item_id text unique not null,
  access_token text not null,
  institution text,
  cursor text,
  last_synced timestamptz,
  error text,
  created_at timestamptz not null default now()
);

create table accounts (
  id text primary key,                              -- Plaid account_id
  household_id uuid not null references households(id) on delete cascade,
  item_id text not null references plaid_items(item_id) on delete cascade,
  name text not null,
  mask text,
  type text,                                        -- depository, credit, loan...
  subtype text,
  balance numeric,
  credit_limit numeric,
  apr numeric,
  due_date date,
  min_payment numeric,
  owner_user uuid references auth.users(id),        -- whose card it is, for "Mine / Theirs"
  hidden boolean not null default false,
  updated_at timestamptz not null default now()
);

create table transactions (
  id text primary key,                              -- Plaid transaction_id
  household_id uuid not null references households(id) on delete cascade,
  account_id text not null references accounts(id) on delete cascade,
  date date not null,
  merchant text not null,
  amount numeric not null,                          -- positive = money out (Plaid convention)
  category text not null,
  plaid_category text,
  pending boolean not null default false,
  kind text not null default 'spend',               -- spend | income | transfer
  split_category text,
  split_pct numeric check (split_pct between 1 and 99),
  personal boolean not null default false,
  note text,
  receipt_path text,
  category_locked boolean not null default false,   -- set when a person changed it by hand
  created_at timestamptz not null default now()
);
create index transactions_household_date on transactions(household_id, date desc);

create table budgets (
  household_id uuid not null references households(id) on delete cascade,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  category text not null,
  amount numeric not null default 0,
  primary key (household_id, month, category)
);

create table rules (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id) on delete cascade,
  match text not null,
  category text not null,
  unique (household_id, match)
);

create table goals (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id) on delete cascade,
  name text not null,
  target numeric not null,
  saved numeric not null default 0,
  by_month text,
  created_at timestamptz not null default now()
);

create table settings (
  household_id uuid primary key references households(id) on delete cascade,
  alert_big numeric not null default 100,
  alert_pct numeric not null default 90,
  debt_payment numeric not null default 450,
  cancel_subs text[] not null default '{}'
);

create table push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text unique not null,
  keys jsonb not null,
  created_at timestamptz not null default now()
);

-- Row-level security
alter table households enable row level security;
alter table members enable row level security;
alter table plaid_items enable row level security;
alter table accounts enable row level security;
alter table transactions enable row level security;
alter table budgets enable row level security;
alter table rules enable row level security;
alter table goals enable row level security;
alter table settings enable row level security;
alter table push_subscriptions enable row level security;

create policy "see own household" on households for select using (id = my_household());
create policy "rename own household" on households for update using (id = my_household());
create policy "see household members" on members for select using (household_id = my_household());
create policy "edit own member row" on members for update using (user_id = auth.uid());

create policy "household rows" on accounts for all using (household_id = my_household()) with check (household_id = my_household());
create policy "household rows" on transactions for all using (household_id = my_household()) with check (household_id = my_household());
create policy "household rows" on budgets for all using (household_id = my_household()) with check (household_id = my_household());
create policy "household rows" on rules for all using (household_id = my_household()) with check (household_id = my_household());
create policy "household rows" on goals for all using (household_id = my_household()) with check (household_id = my_household());
create policy "household rows" on settings for all using (household_id = my_household()) with check (household_id = my_household());
create policy "own push subs" on push_subscriptions for all using (user_id = auth.uid()) with check (user_id = auth.uid());
-- Clients may see which banks are linked, but never the token.
create or replace function linked_banks() returns table(id uuid, institution text, last_synced timestamptz, error text)
language sql stable security definer set search_path = public as $$
  select id, institution, last_synced, error from plaid_items where household_id = my_household()
$$;
grant execute on function linked_banks() to authenticated;

-- First sign-in: create a household, or join one with an invite code.
create or replace function start_household(p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare h uuid;
begin
  if my_household() is not null then return my_household(); end if;
  insert into households default values returning id into h;
  insert into members(household_id, user_id, display_name) values (h, auth.uid(), p_name);
  insert into settings(household_id) values (h);
  insert into budgets(household_id, month, category, amount)
    select h, to_char(now(), 'YYYY-MM'), c, a from (values
      ('Groceries',650),('Dining out',180),('Gas',220),('Shopping',250),('Bills & utilities',420),
      ('Subscriptions',45),('Kids & family',120),('Fun',100),('Other',100)) v(c,a);
  return h;
end $$;

create or replace function join_household(p_code text, p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare h uuid;
begin
  if my_household() is not null then raise exception 'You are already in a household'; end if;
  select id into h from households where invite_code = upper(trim(p_code));
  if h is null then raise exception 'That invite code was not found'; end if;
  insert into members(household_id, user_id, display_name) values (h, auth.uid(), p_name);
  return h;
end $$;

revoke execute on function start_household(text), join_household(text, text), my_household(), linked_banks() from public, anon;
grant execute on function start_household(text), join_household(text, text), my_household() to authenticated;

-- Receipt photos: private bucket, files stored under <household_id>/...
insert into storage.buckets (id, name, public) values ('receipts', 'receipts', false) on conflict do nothing;
create policy "household receipts" on storage.objects for all
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = my_household()::text)
  with check (bucket_id = 'receipts' and (storage.foldername(name))[1] = my_household()::text);
