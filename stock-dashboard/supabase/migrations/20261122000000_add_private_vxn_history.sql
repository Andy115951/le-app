create table public.stock_vxn_history (
  user_id uuid primary key references auth.users(id) on delete cascade,
  source_name text not null check (char_length(btrim(source_name)) between 1 and 80),
  series_csv text not null check (
    octet_length(series_csv) between 12 and 524288
    and split_part(series_csv, chr(10), 1) = 'date,close'
  ),
  updated_at timestamptz not null default now()
);

alter table public.stock_vxn_history enable row level security;
revoke all on table public.stock_vxn_history from public, anon, authenticated;
grant select on table public.stock_vxn_history to authenticated;
grant select, insert, update, delete on table public.stock_vxn_history to service_role;

create policy vxn_select_own on public.stock_vxn_history
  for select to authenticated
  using ((select auth.uid()) = user_id);
