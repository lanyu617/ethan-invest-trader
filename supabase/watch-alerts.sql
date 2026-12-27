-- Reuse the existing paper-minute ticket. Never register another scheduled job.
-- Only the application can open the encrypted account high-water and message text.
create table if not exists ethan_alert.watch_state (
  account text primary key,
  slot bigint not null,
  sealed text not null
);
create table if not exists ethan_alert.watch_history (
  account text not null,
  event_id text not null,
  recorded timestamptz not null default clock_timestamp(),
  sealed text not null,
  primary key (account,event_id)
);
create index if not exists watch_recent on ethan_alert.watch_history(account,recorded desc);
alter table ethan_alert.watch_state enable row level security;
alter table ethan_alert.watch_history enable row level security;
revoke all on ethan_alert.watch_state,ethan_alert.watch_history from public,anon,authenticated,service_role;

create or replace function ethan_alert.reserve_watch(
  who text, job bigint, expected bigint, encrypted text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare seen bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('ethan-watch:'||who,0));
  select slot into seen from ethan_alert.watch_state where account=who;
  if seen is distinct from expected or seen>=job then return false; end if;
  insert into ethan_alert.watch_state (account,slot,sealed) values(who,job,encrypted)
    on conflict(account) do update set slot=excluded.slot,sealed=excluded.sealed;
  return true;
end $$;
revoke all on function ethan_alert.reserve_watch(text,bigint,bigint,text)
  from public,anon,authenticated,service_role;

create or replace function public.ethan_watch_alert(owner text,token uuid,op text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  job bigint;
  prefs jsonb;
  rules_now jsonb;
  prior ethan_alert.watch_state%rowtype;
  result jsonb;
  devices jsonb:='[]';
  encrypted text:=payload->>'sealed';
begin
  if owner is null or btrim(owner)='' then return null; end if;
  if op='history' then
    select coalesce(jsonb_agg(latest.sealed order by latest.recorded desc),'[]'::jsonb) into result
      from (select h.sealed,h.recorded from ethan_alert.watch_history h
        where h.account=owner and h.recorded>now()-interval '30 days' order by h.recorded desc limit 100) latest;
    return jsonb_build_object('events',result,
      'enabled',exists(select 1 from cron.job where jobname='ethan-paper-minute-v1' and active),
      'lastSlot',(select slot from ethan_alert.watch_state where account=owner));
  elsif op='record' then
    -- This branch receives encrypted summaries only. It never reads a device list.
    if encrypted is null or length(encrypted) not between 1 and 24576 or
       coalesce(payload->>'id','') !~ '^[a-z0-9-]{3,80}$' then return null; end if;
    insert into ethan_alert.watch_history(account,event_id,sealed) values(owner,payload->>'id',encrypted)
      on conflict (account,event_id) do nothing;
    if not found then return 'false'::jsonb; end if;
    delete from ethan_alert.watch_history where account=owner and (recorded<=now()-interval '30 days'
      or event_id in (select h.event_id from ethan_alert.watch_history h
         where h.account=owner order by h.recorded desc offset 100));
    return 'true'::jsonb;
  end if;

  if token is null then return null; end if;
  select r.slot into job from ethan_minute.runs r
    where r.ticket=token and r.account=owner and r.status='running' and r.slot is not null
      and r.dispatched>clock_timestamp()-interval '55 seconds'
      and r.slot=floor(extract(epoch from clock_timestamp())/60)::bigint;
  if job is null then return null; end if;
  select state->'preferences' into prefs from public.ethan_state where id=true;
  rules_now:=prefs->'watch';
  if jsonb_typeof(rules_now) is distinct from 'object' then return null; end if;
  if op='read' then
    select * into prior from ethan_alert.watch_state where account=owner;
    if prior.slot>=job then return null; end if;
    return jsonb_build_object('rules',rules_now,'revision',prior.slot,'sealed',prior.sealed);
  elsif op='commit' then
    if payload->'rules' is distinct from rules_now or encrypted is null or
       length(encrypted) not between 1 and 32768 or jsonb_typeof(payload->'hit') is distinct from 'boolean'
       then return null; end if;
    if not ethan_alert.reserve_watch(owner,job,(payload->>'revision')::bigint,encrypted)
       then return null; end if;
    if payload->'hit'='true'::jsonb then
      select coalesce(jsonb_agg(d.subscription),'[]'::jsonb) into devices
        from ethan_alert.devices d where d.account=owner;
    end if;
    return jsonb_build_object('masked',prefs->'mask' is distinct from 'false'::jsonb,'devices',devices);
  end if;
  return null;
end $$;
revoke all on function public.ethan_watch_alert(text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.ethan_watch_alert(text,uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
