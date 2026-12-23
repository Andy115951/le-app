create table public.idea_passkeys (
  id text primary key,
  label text not null,
  public_key text not null,
  counter bigint not null check (counter >= 0),
  created_at timestamptz not null default now()
);

create table public.idea_passkey_challenges (
  hash text primary key,
  expires_at timestamptz not null
);

alter table public.idea_passkeys enable row level security;
alter table public.idea_passkey_challenges enable row level security;
revoke all on public.idea_passkeys, public.idea_passkey_challenges from public, anon, authenticated;
grant select, insert, update, delete on public.idea_passkeys, public.idea_passkey_challenges to service_role;

create function public.idea_consume_passkey_challenge(challenge_hash text, deadline timestamptz)
returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  if deadline <= clock_timestamp() then return false; end if;
  delete from public.idea_passkey_challenges where expires_at <= clock_timestamp();
  insert into public.idea_passkey_challenges (hash, expires_at) values (challenge_hash, deadline)
    on conflict (hash) do nothing;
  return found;
end;
$$;

revoke all on function public.idea_consume_passkey_challenge(text, timestamptz) from public, anon, authenticated;
grant execute on function public.idea_consume_passkey_challenge(text, timestamptz) to service_role;
