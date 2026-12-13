-- Installed by scripts/market-alerts.mjs. No privileges on the investment ledger.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create schema if not exists ethan_alert;
revoke all on schema ethan_alert from public, anon, authenticated;
create table if not exists ethan_alert.devices (
  endpoint text primary key, account text not null, subscription jsonb not null, updated timestamptz default now()
);
create table if not exists ethan_alert.preferences (
  account text primary key, settings jsonb not null
);
create table if not exists ethan_alert.automation (
  account text primary key, enabled boolean not null default false
);
create table if not exists ethan_alert.runs (
  slot text primary key, ticket uuid unique not null, dispatched timestamptz not null,
  status text not null, request_id bigint, account text, summary jsonb, delivery jsonb
);
alter table ethan_alert.runs add column if not exists sealed_review text;
revoke all on all tables in schema ethan_alert from public, anon, authenticated;

create or replace function public.ethan_push(op text, owner text, target text, details jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if op='ready' then return true; end if;
  if op='check' then
    return exists(select 1 from ethan_alert.devices where account=owner and endpoint=target);
  elsif op='subscribe' then
    if length(target)>2048 or details->>'endpoint' is distinct from target then return false; end if;
    insert into ethan_alert.devices(endpoint,account,subscription) values(target,owner,details)
    on conflict (endpoint) do update set account=excluded.account,subscription=excluded.subscription,updated=now();
    return true;
  elsif op='remove' then
    delete from ethan_alert.devices where account=owner and endpoint=target;
    return true;
  end if;
  return false;
end $$;

-- Only a short-lived single-use ticket traverses pg_net. No permanent credentials in jobs or headers.
create or replace function ethan_alert.dispatch(probe boolean default false)
returns bigint language plpgsql security invoker set search_path='' as $$
declare
  local_time timestamp := now() at time zone 'America/New_York';
  minute integer := extract(hour from local_time)::int*60 + extract(minute from local_time)::int;
  scheduled integer;
  label text;
  nonce uuid:=gen_random_uuid();
  net_id bigint;
begin
  if probe then
    label:='probe-'||gen_random_uuid();
  else
    if extract(isodow from local_time)>5 then return null; end if;
    -- First fresh quote, then six half-hour intervals and either close.
    -- The application independently checks holidays, half days and the feed.
    select max(m) into scheduled from unnest(array[572,600,630,660,690,720,750,780,960]) m
      where minute-m in (0,2,4);
    if scheduled is null then return null; end if;
    label:=to_char(date_trunc('day',local_time)+scheduled*interval '1 min','YYYY-MM-DD HH24:MI');
  end if;
  delete from ethan_alert.runs where dispatched < now()-interval '7 days';
  update ethan_alert.runs set sealed_review=null
    where sealed_review is not null and left(slot,10)<to_char(local_time,'YYYY-MM-DD');
  insert into ethan_alert.runs as r(slot,ticket,dispatched,status)
    values(label,nonce,now(),'pending')
    on conflict (slot) do update set ticket=excluded.ticket,dispatched=excluded.dispatched,status='pending'
      where r.status in ('retry','pending','running') and r.dispatched<now()-interval '75 seconds';
  if not found then return null; end if;
  select net.http_post(
    url:='https://ethaninvesttrader.vercel.app/api/cron/market',
    headers:='{"Content-Type":"application/json"}'::jsonb,
    body:=jsonb_build_object('ticket',nonce), timeout_milliseconds:=case when scheduled=630 then 275000 else 55000 end
  ) into net_id;
  update ethan_alert.runs set request_id=net_id where ticket=nonce;
  return net_id;
end $$;

create or replace function public.ethan_market_work(op text, owner text, token uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  job text;
  result jsonb;
  prefs jsonb;
  incoming jsonb;
  handled jsonb;
  newer boolean;
  today text:=to_char(now() at time zone 'America/New_York','YYYY-MM-DD');
begin
  if op='ai_get' then
    return to_jsonb(exists(select 1 from ethan_alert.automation where account=owner and enabled));
  elsif op='ai_set' then
    if jsonb_typeof(payload->'enabled') is distinct from 'boolean' then return null; end if;
    insert into ethan_alert.automation(account,enabled) values(owner,(payload->>'enabled')::boolean)
      on conflict(account) do update set enabled=excluded.enabled;
    return payload->'enabled';
  elsif op='review' then
    select jsonb_build_object('sealed',r.sealed_review,'verdictAt',p.settings->'verdictAt') into result
      from ethan_alert.preferences p left join ethan_alert.runs r on r.account=p.account and r.slot=today||' 10:30'
      where p.account=owner and p.settings->>'day'=today;
    return result;
  elsif op='preferences' then
    -- An empty checklist on a second device must not reactivate reminders.
    -- Remove only IDs explicitly unmarked, and never carry them to tomorrow.
    perform pg_advisory_xact_lock(726193865);
    select settings into prefs from ethan_alert.preferences where account=owner;
    if prefs->>'day'>payload->>'day' then return 'false'::jsonb; end if;
    incoming:=payload-'removed';
    newer:=true;
    if prefs->>'day'=payload->>'day' then
      newer:=(prefs->>'asOf')<=(payload->>'asOf');
      if not newer then incoming:=prefs; end if;
      -- A newer free preview can arrive while a paid review is in flight.
      -- Resolve the latest verdict independently from the latest checklist.
      if payload->>'ai'='true' and coalesce(prefs->>'verdictAt','')<=payload->>'asOf' then
        incoming:=incoming||jsonb_build_object('holdBuys',payload->'holdBuys','verdictAt',payload->'asOf');
      else
        incoming:=incoming||jsonb_build_object('holdBuys',prefs->'holdBuys','verdictAt',prefs->'verdictAt');
      end if;
      select coalesce(jsonb_agg(distinct id),'[]'::jsonb) into handled
        from jsonb_array_elements_text(coalesce(prefs->'handledIds','[]'::jsonb) ||
             coalesce(payload->'handledIds','[]'::jsonb)) ids(id)
        where not (coalesce(payload->'removed','[]'::jsonb) ? id);
      incoming:=incoming||jsonb_build_object('handledIds',handled);
    elsif payload->>'ai'='true' then
      incoming:=incoming||jsonb_build_object('verdictAt',payload->'asOf');
    end if;
    insert into ethan_alert.preferences(account,settings) values(owner,incoming)
      on conflict(account) do update set settings=excluded.settings;
    return to_jsonb(newer);
  elsif op='recent' then
    select coalesce(jsonb_agg(item order by item->>'at' desc),'[]') into result from (
      select summary as item from ethan_alert.runs where account=owner and summary is not null
      order by dispatched desc limit 8
    ) latest;
    return result;
  elsif op='claim' then
    update ethan_alert.runs set status='running',account=owner
      where ticket=token and status='pending' and dispatched>now()-interval '90 seconds'
      returning slot into job;
    if job is null then return null; end if;
    select settings into prefs from ethan_alert.preferences where account=owner;
    return jsonb_build_object('slot',job,'preferences',prefs,
      'aiEnabled',exists(select 1 from ethan_alert.automation where account=owner and enabled),
      'observations',(select jsonb_agg(jsonb_build_object('at',summary->'quoteAt','price',summary->'price') order by slot)
        from ethan_alert.runs where account=owner and slot in (today||' 09:32',today||' 10:00')
          and job=today||' 10:30' and summary->>'price' is not null and summary->>'quoteAt' is not null),
      'previous',(
      select summary->'price' from ethan_alert.runs
      where account=owner and left(slot,10)=left(job,10) and slot<job
        and summary->>'price' is not null order by slot desc limit 1));
  elsif op='ai_begin' then
    -- A reviewing ticket is never replaced by a +2/+4 minute dispatch.
    update ethan_alert.runs set status='reviewing'
      where ticket=token and account=owner and status='running' and slot=today||' 10:30'
        and exists(select 1 from ethan_alert.automation where account=owner and enabled);
    return to_jsonb(found);
  elsif op='ai_finish' then
    update ethan_alert.runs set sealed_review=payload->>'sealed',status='reviewed'
      where ticket=token and account=owner and status='reviewing' and slot=today||' 10:30';
    if not found then return null; end if;
    perform public.ethan_market_work('preferences',owner,null,payload->'preferences');
    select settings into prefs from ethan_alert.preferences where account=owner;
    return prefs;
  elsif op='record' then
    -- Commit the summary once before delivery so a slow or repeated call never broadcasts twice.
    update ethan_alert.runs set status='recorded',summary=payload
      where ticket=token and account=owner and status in ('running','reviewing','reviewed');
    if not found then return null; end if;
    select coalesce(jsonb_agg(subscription),'[]') into result from ethan_alert.devices where account=owner;
    return result;
  elsif op in ('skipped','retry','verified','done') then
    update ethan_alert.runs set status=op,delivery=payload
      where ticket=token and account=owner and status=case when op='done' then 'recorded' else 'running' end;
    return to_jsonb(found);
  end if;
  return null;
end $$;

revoke all on function ethan_alert.dispatch(boolean) from public,anon,authenticated;
revoke all on function public.ethan_push(text,text,text,jsonb) from public,anon,authenticated;
revoke all on function public.ethan_market_work(text,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.ethan_push(text,text,text,jsonb) to service_role;
grant execute on function public.ethan_market_work(text,text,uuid,jsonb) to service_role;
notify pgrst, 'reload schema';
