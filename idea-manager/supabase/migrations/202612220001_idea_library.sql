create table public.idea_library (
  id integer primary key check (id = 1),
  revision bigint not null default 0,
  body text not null
);
insert into public.idea_library (id, body) values (1, '{"entries":[],"references":[],"reflections":[]}');

create table public.idea_access (
  id integer primary key check (id = 1),
  ai_revision bigint not null default 0,
  ai_read boolean not null default false,
  ai_write boolean not null default false,
  ai_token text,
  mobile_token text
);
insert into public.idea_access (id) values (1);

create table public.idea_approvals (
  kind text primary key check (kind in ('restore', 'remove')),
  secret_hash text not null,
  subject text not null,
  revision bigint not null,
  expires_at timestamptz not null
);

create table public.idea_receipts (
  id uuid primary key,
  payload_hash text not null,
  revision bigint not null
);

alter table public.idea_library enable row level security;
alter table public.idea_access enable row level security;
alter table public.idea_approvals enable row level security;
alter table public.idea_receipts enable row level security;

revoke all on public.idea_library, public.idea_access, public.idea_approvals, public.idea_receipts
  from public, anon, authenticated;
grant select, update on public.idea_library, public.idea_access to service_role;
grant select, insert, update, delete on public.idea_approvals to service_role;
grant select, insert on public.idea_receipts to service_role;

create function public.idea_commit(
  expected_revision bigint, next_body text,
  approval_kind text default null, approval_hash text default null, approval_subject text default null,
  receipt_id uuid default null, receipt_hash text default null
) returns text
language plpgsql security invoker set search_path = '' as $$
declare
  current_revision bigint;
  existing_hash text;
begin
  -- Lock the library first so approval consumption and receipt creation share the commit.
  select revision into strict current_revision from public.idea_library where id = 1 for update;
  if receipt_id is not null then
    select payload_hash into existing_hash from public.idea_receipts where id = receipt_id;
    if found then
      if existing_hash = receipt_hash then return 'duplicate'; end if;
      return 'collision';
    end if;
  end if;
  if current_revision <> expected_revision then return 'conflict'; end if;

  if approval_kind is not null then
    delete from public.idea_approvals where kind = approval_kind
      and secret_hash = approval_hash and subject = approval_subject
      and revision = expected_revision and expires_at > clock_timestamp();
    if not found then return 'approval'; end if;
  end if;

  update public.idea_library set body = next_body, revision = revision + 1
    where id = 1 and revision = expected_revision;
  if receipt_id is not null then
    insert into public.idea_receipts (id, payload_hash, revision)
      values (receipt_id, receipt_hash, expected_revision + 1);
  end if;
  return 'committed';
end;
$$;

revoke all on function public.idea_commit(bigint, text, text, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.idea_commit(bigint, text, text, text, text, uuid, text) to service_role;
