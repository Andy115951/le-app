-- Run against an isolated database after the migration. The assertions roll back their writes.
begin;

do $$
declare
  client_role text;
  relation text;
begin
  foreach client_role in array array['anon', 'authenticated'] loop
    foreach relation in array array['idea_library', 'idea_access', 'idea_approvals', 'idea_receipts'] loop
      if has_table_privilege(client_role, 'public.' || relation, 'SELECT,INSERT,UPDATE,DELETE') then
        raise exception 'Unexpected client grant on %', relation;
      end if;
    end loop;
    if has_function_privilege(client_role, 'public.idea_commit(bigint,text,text,text,text,uuid,text)', 'EXECUTE') then
      raise exception 'Unexpected client grant on idea_commit';
    end if;
  end loop;
  if (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relrowsecurity and c.relname in ('idea_library', 'idea_access', 'idea_approvals', 'idea_receipts')) <> 4 then
    raise exception 'RLS must be enabled on all idea tables';
  end if;
end;
$$;

set local role service_role;
do $$
declare
  old_revision bigint;
  sample_body text := '{"entries":[],"references":[],"reflections":[]}';
  capture_id uuid := gen_random_uuid();
begin
  select revision into strict old_revision from public.idea_library where id = 1;
  insert into public.idea_approvals (kind, secret_hash, subject, revision, expires_at)
    values ('restore', 'synthetic-hash', 'synthetic-subject', old_revision, now() + interval '5 minutes');

  if public.idea_commit(old_revision, sample_body, 'restore', 'missing-hash', 'synthetic-subject') <> 'approval'
     or public.idea_commit(old_revision - 1, sample_body, 'restore', 'synthetic-hash', 'synthetic-subject') <> 'conflict' then
    raise exception 'An invalid or stale approval was accepted';
  end if;
  if public.idea_commit(old_revision, sample_body, 'restore', 'synthetic-hash', 'synthetic-subject') <> 'committed' then
    raise exception 'A valid approval was rejected';
  end if;
  if exists (select 1 from public.idea_approvals where kind = 'restore') then
    raise exception 'A successful write must consume the approval';
  end if;
  insert into public.idea_approvals (kind, secret_hash, subject, revision, expires_at)
    values ('remove', 'synthetic-hash', 'synthetic-subject', old_revision + 1, now() - interval '1 second');
  if public.idea_commit(old_revision + 1, sample_body, 'remove', 'synthetic-hash', 'synthetic-subject') <> 'approval' then
    raise exception 'An expired approval was accepted';
  end if;

  if public.idea_commit(old_revision + 1, sample_body, receipt_id => capture_id, receipt_hash => 'synthetic-capture') <> 'committed' then
    raise exception 'A new phone entry was rejected';
  end if;
  if public.idea_commit(old_revision + 1, sample_body, receipt_id => capture_id, receipt_hash => 'synthetic-capture') <> 'duplicate'
     or public.idea_commit(old_revision + 2, sample_body, receipt_id => capture_id, receipt_hash => 'other-capture') <> 'collision' then
    raise exception 'A replay or a collision was classified incorrectly';
  end if;
  if (select revision from public.idea_library where id = 1) <> old_revision + 2
     or (select revision from public.idea_receipts where id = capture_id) <> old_revision + 2 then
    raise exception 'A replay changed the original receipt or the library revision';
  end if;
end;
$$;
rollback;
