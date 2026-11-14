-- Create a physical spread and reserve its quota in the same transaction.
-- Card IDs are validated against the deck by the server before calling this service-only RPC.
begin;
set local lock_timeout = '5s';

create or replace function public.tarot_create_manual_reading(p_input jsonb)
returns public.tarot_readings
language plpgsql set search_path = public, pg_temp as $fn$
declare
  v_id uuid := (p_input->>'id')::uuid;
  v_user uuid := (p_input->>'user_id')::uuid;
  v_anon text := nullif(p_input->>'anonymous_id', '');
  v_subject text;
  v_day date := (now() at time zone 'UTC')::date;
  v_used integer;
  v_limit integer;
  v_count integer;
  v_row public.tarot_readings;
  v_source text := coalesce(p_input->>'draw_source', 'digital');
  v_cards jsonb := p_input->'physical_cards';
  v_result jsonb;
begin
  if (v_user is null) = (v_anon is null) then raise exception 'invalid_owner' using errcode='22023'; end if;
  v_subject := case when v_user is not null then 'user:'||v_user else 'anon:'||v_anon end;
  v_limit := case when v_user is not null then 10 else 1 end;
  v_count := case p_input->>'spread_type'
    when 'single' then 1 when 'three_card' then 3 when 'five_cross' then 5
    when 'relation_dual' then 3 when 'choice_fork' then 3 when 'moon_triad' then 3 when 'celtic_cross' then 10 else 0 end;
  if v_id is null or v_count=0 or jsonb_typeof(p_input->'positions') is distinct from 'array' then
    raise exception 'invalid_draw' using errcode='22023';
  end if;
  if jsonb_array_length(p_input->'positions')<>v_count then
    raise exception 'invalid_positions' using errcode='22023';
  end if;
  if v_source='physical' then
    if jsonb_typeof(v_cards) is distinct from 'array' then
      raise exception 'invalid_physical_cards' using errcode='22023';
    end if;
    if jsonb_array_length(v_cards)<>v_count
      or (select count(distinct c->>'cardId') from jsonb_array_elements(v_cards) c)<>v_count
      or exists(select 1 from jsonb_array_elements(v_cards) c
        where jsonb_typeof(c->'cardId') is distinct from 'string'
          or jsonb_typeof(c->'reversed') is distinct from 'boolean') then
      raise exception 'invalid_physical_cards' using errcode='22023';
    end if;
    select jsonb_build_object(
      'source','physical','spread',p_input->>'spread_type','cards',
      jsonb_agg(jsonb_build_object(
        'position',pos->>'position','positionLabel',pos->>'positionLabel',
        'cardId',v_cards->(ord::integer-1)->>'cardId',
        'reversed',v_cards->(ord::integer-1)->'reversed'
      ) order by ord)
    ) into v_result
    from jsonb_array_elements(p_input->'positions') with ordinality a(pos,ord);
  elsif v_source='digital' and v_cards is null then
    v_result := jsonb_build_object('spread',p_input->>'spread_type','cards','[]'::jsonb);
  else
    raise exception 'invalid_draw_source' using errcode='22023';
  end if;
  -- Lock one owner's UTC-day counter before checking both idempotency and quota.
  insert into public.tarot_usage_counters(subject_key,day) values(v_subject,v_day) on conflict do nothing;
  select readings_count into v_used from public.tarot_usage_counters where subject_key=v_subject and day=v_day for update;
  select * into v_row from public.tarot_readings where id=v_id;
  if found then
    if v_row.deleted_at is not null or v_row.user_id is distinct from v_user or v_row.anonymous_id is distinct from v_anon
      or v_row.question is distinct from p_input->>'question' or v_row.spread_type is distinct from p_input->>'spread_type'
      or v_row.scene is distinct from p_input->>'scene' or v_row.detail_level is distinct from p_input->>'detail_level'
      or v_row.ritual_speed is distinct from p_input->>'ritual_speed'
      or v_row.silent_reveal is distinct from (p_input->>'silent_reveal')::boolean
      or coalesce(v_row.spread_result->>'source','digital') is distinct from v_source
      or (v_source='physical' and v_row.spread_result is distinct from v_result) then
      raise exception 'request_conflict' using errcode='P0001';
    end if;
    return v_row;
  end if;
  if v_used>=v_limit then raise exception 'reading_quota' using errcode='P0001'; end if;
  insert into public.tarot_readings(id,user_id,anonymous_id,title,question,scene,spread_type,spread_result,status,detail_level,ritual_speed,silent_reveal,draw_state)
  values(v_id,v_user,v_anon,left(p_input->>'question',24),p_input->>'question',p_input->>'scene',p_input->>'spread_type',
    v_result,case when v_source='physical' then 'revealed' else 'drawing' end,p_input->>'detail_level',p_input->>'ritual_speed',
    (p_input->>'silent_reveal')::boolean,
    case when v_source='digital' then
      jsonb_build_object('version',1,'positions',p_input->'positions','cutIndex',null,'selected','[]'::jsonb,'picked','[]'::jsonb,'revision',0)
    end)
  returning * into v_row;
  update public.tarot_usage_counters set readings_count=readings_count+1 where subject_key=v_subject and day=v_day;
  return v_row;
end
$fn$;

-- CREATE OR REPLACE retains the service-only function privileges.
-- A separate entry point makes physical creation fail closed on an older schema.
create or replace function public.tarot_create_physical_reading(p_input jsonb)
returns public.tarot_readings
language sql set search_path = public, pg_temp as $fn$
  select public.tarot_create_manual_reading(p_input || '{"draw_source":"physical"}'::jsonb);
$fn$;
revoke all on function public.tarot_create_physical_reading(jsonb) from public,anon,authenticated;
grant execute on function public.tarot_create_physical_reading(jsonb) to service_role;

notify pgrst, 'reload schema';
commit;
