create table net_worth (
  household_id uuid not null references households(id) on delete cascade,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  value numeric not null,
  primary key (household_id, month)
);
alter table net_worth enable row level security;
create policy "household rows" on net_worth for all using (household_id = my_household()) with check (household_id = my_household());
drop policy "edit own member row" on members;
create policy "edit household member rows" on members for update using (household_id = my_household()) with check (household_id = my_household());
