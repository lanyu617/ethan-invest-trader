-- Installs a per-account latch only. The existing paper-minute job is the
-- only clock. No scheduler, account settings or device list is modified.
create table if not exists ethan_alert.crossings (
  account text primary key,
  processed bigint not null,
  session_day date not null,
  rules jsonb not null,
  state jsonb not null
);
alter table ethan_alert.crossings enable row level security;
revoke all on ethan_alert.crossings from public, anon, authenticated, service_role;

-- A later worker must re-read if the latch changed while it fetched prices.
-- Refuse duplicate or out-of-order slots even if the rule was just edited.
create or replace function ethan_alert.reserve_crossing(
  who text, slot_id bigint, expected bigint, current_rules jsonb, next_state jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
declare
  seen bigint;
  trading_day date:=(to_timestamp(slot_id*60) at time zone 'America/New_York')::date;
begin
  perform pg_advisory_xact_lock(hashtextextended('ethan-minute-alert:'||who,0));
  select processed into seen from ethan_alert.crossings where account=who;
  if seen is distinct from expected or seen>=slot_id then return false; end if;
  insert into ethan_alert.crossings(account,processed,session_day,rules,state)
    values(who,slot_id,trading_day,current_rules,next_state)
  on conflict(account) do update set processed=excluded.processed,session_day=excluded.session_day,
    rules=excluded.rules,state=excluded.state;
  return true;
end $$;
revoke all on function ethan_alert.reserve_crossing(text,bigint,bigint,jsonb,jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.ethan_minute_alert(owner text,token uuid,op text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  job bigint;
  trading_day date;
  prefs jsonb;
  rules_now jsonb;
  memo ethan_alert.crossings%rowtype;
  next_state jsonb;
  subscribers jsonb:='[]';
begin
  if owner is null or btrim(owner)='' or token is null then return null; end if;
  select r.slot into job from ethan_minute.runs r
    where r.ticket=token and r.status='running' and r.account=owner
      and r.slot is not null and r.dispatched>clock_timestamp()-interval '55 seconds';
  if job is null then return null; end if;
  select state->'preferences' into prefs from public.ethan_state where id=true;
  rules_now:=prefs->'alerts';
  if rules_now->>'mode' is distinct from 'minute' then return null; end if;
  trading_day:=(to_timestamp(job*60) at time zone 'America/New_York')::date;
  select * into memo from ethan_alert.crossings c where c.account=owner;
  if memo.processed>=job then return null; end if;
  if op='read' then
    if not exists(select 1 from ethan_alert.devices d where d.account=owner) then return null; end if;
    return jsonb_build_object('rules',rules_now,'revision',memo.processed,
      'previous',case when memo.session_day=trading_day and memo.rules=rules_now then memo.state else null end);
  elsif op='commit' then
    -- Re-check the current setting and mask just before reserving this send.
    if payload->'rules' is distinct from rules_now then return null; end if;
    next_state:=payload->'state';
    if jsonb_typeof(next_state) is distinct from 'object' or
      jsonb_typeof(next_state->'bar') is distinct from 'number' or
      (next_state->>'bar')::bigint not between job-2 and job-1 or
      jsonb_typeof(next_state->'active') is distinct from 'number' or
      (next_state->>'active')::integer not between 0 and 7 or
      jsonb_typeof(next_state->'last') is distinct from 'array' or
      jsonb_array_length(next_state->'last')<>3 or length(next_state::text)>180 or
      jsonb_typeof(payload->'hit') is distinct from 'boolean'
    then return null; end if;
    if not ethan_alert.reserve_crossing(owner,job,(payload->>'revision')::bigint,rules_now,next_state)
    then return null; end if;
    if payload->'hit'='true'::jsonb then
      select coalesce(jsonb_agg(d.subscription),'[]'::jsonb) into subscribers
        from ethan_alert.devices d where d.account=owner;
    end if;
    return jsonb_build_object('masked',prefs->'mask' is distinct from 'false'::jsonb,'devices',subscribers);
  end if;
  return null;
end $$;
revoke all on function public.ethan_minute_alert(text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.ethan_minute_alert(text,uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
