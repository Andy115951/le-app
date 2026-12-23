-- Run against an isolated database after the passkey migration.
begin;

do $$
declare
  client_role text;
begin
  foreach client_role in array array['anon', 'authenticated'] loop
    if has_table_privilege(client_role, 'public.idea_passkeys', 'SELECT,INSERT,UPDATE,DELETE')
       or has_table_privilege(client_role, 'public.idea_passkey_challenges', 'SELECT,INSERT,UPDATE,DELETE')
       or has_function_privilege(client_role, 'public.idea_consume_passkey_challenge(text,timestamptz)', 'EXECUTE') then
      raise exception 'Unexpected client grant for passkeys';
    end if;
  end loop;
  if (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relrowsecurity and c.relname in ('idea_passkeys', 'idea_passkey_challenges')) <> 2 then
    raise exception 'Both passkey tables must have RLS enabled';
  end if;
end;
$$;

set local role service_role;
do $$
declare
  fixture text := gen_random_uuid()::text;
begin
  if not public.idea_consume_passkey_challenge(fixture, now() + interval '5 minutes') then
    raise exception 'A valid challenge was rejected';
  end if;
  if public.idea_consume_passkey_challenge(fixture, now() + interval '5 minutes') then
    raise exception 'A used challenge was accepted again';
  end if;
  if public.idea_consume_passkey_challenge(fixture || '-expired', now() - interval '1 second') then
    raise exception 'An expired challenge was accepted';
  end if;
end;
$$;
rollback;
