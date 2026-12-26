-- Install separately from the market alerts and portfolio tables. Only one-use
-- tickets cross pg_net. The simulation itself runs in the application server.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create schema if not exists ethan_minute;
revoke all on schema ethan_minute from public, anon, authenticated, service_role;

create table if not exists ethan_minute.runs (
  ticket uuid primary key default gen_random_uuid(),
  slot bigint unique, -- UTC epoch minute. A NULL slot is a probe.
  dispatched timestamptz not null default clock_timestamp(),
  request_id bigint,
  status text not null default 'pending',
  account text,
  summary jsonb
);
create index if not exists minute_recent on ethan_minute.runs(dispatched desc);
alter table ethan_minute.runs enable row level security;
revoke all on ethan_minute.runs from public, anon, authenticated, service_role;

create or replace function ethan_minute.dispatch(probe boolean default false)
returns bigint language plpgsql security invoker set search_path='' as $$
declare
  local_time timestamp := clock_timestamp() at time zone 'America/New_York';
  scheduled bigint;
  nonce uuid;
  net_id bigint;
begin
  if not probe then
    if extract(isodow from local_time)>5 or local_time::time<time '09:30'
      or local_time::time>=time '16:01' then return null; end if;
    -- The server uses the shared holiday/early-close calendar. Once it confirms
    -- closure there is no need to send more requests that day.
    if exists(select 1 from ethan_minute.runs where status='closed'
      and dispatched >= (local_time::date::timestamp at time zone 'America/New_York')) then return null; end if;
    -- Offset from the market alerts and give the previous bar time to settle.
    perform pg_sleep(greatest(0,5-extract(second from local_time))::double precision);
    scheduled:=floor(extract(epoch from clock_timestamp())/60)::bigint;
  end if;
  delete from ethan_minute.runs where dispatched < now()-interval '7 days';
  insert into ethan_minute.runs(slot) values(scheduled)
    on conflict (slot) do nothing returning ticket into nonce;
  if nonce is null then return null; end if;
  select net.http_post(
    url:='https://ethaninvesttrader.vercel.app/api/cron/paper-minute',
    headers:='{"Content-Type":"application/json"}'::jsonb,
    body:=jsonb_build_object('ticket',nonce), timeout_milliseconds:=55000
  ) into net_id;
  update ethan_minute.runs set request_id=net_id where ticket=nonce;
  return net_id;
end $$;

create or replace function public.ethan_paper_minute(op text, owner text, token uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
  latest timestamptz;
  successes jsonb;
  completed jsonb;
begin
  if owner is null or btrim(owner)='' then return null; end if;
  if op='status' then
    -- Ignore probes, closed sessions and callbacks still in flight. A timeout
    -- after claiming remains visible even if the function never reported back.
    select dispatched,jsonb_build_object('at',dispatched,
      'status',case when status='running' then 'failed' else status end,
      'summary',summary) into latest,result
      from ethan_minute.runs where account=owner and slot is not null and
        (status in ('ok','partial','failed') or (status='running' and dispatched<now()-interval '75 seconds'))
      order by dispatched desc limit 1;
    -- Never include task tickets, account IDs, or the raw HTTP response.
    -- An idle position check is a success. Waiting for a seed is not.
    select jsonb_object_agg(k,at) into successes from (
      select k,max(dispatched) as at
      from ethan_minute.runs cross join unnest(array['paper','short','derivatives',
        'portfolio','portfolioShort','portfolioDerivatives']) as keys(k)
      where account=owner and slot is not null and status in ('ok','partial')
        and dispatched>=now()-interval '7 days'
        and summary->>k in ('saved','idle','duplicate')
      group by k
    ) as last_seen;
    -- Return only completed UTC minute numbers in the latest observed session.
    -- The app uses its trading calendar to check coverage, including early closes.
    select jsonb_agg(slot order by slot) into completed from ethan_minute.runs
      where account=owner and slot is not null and status in ('ok','partial')
        and dispatched >= (date_trunc('day',latest at time zone 'America/New_York') at time zone 'America/New_York')
        and dispatched<=latest;
    return jsonb_build_object('enabled',exists(
      select 1 from cron.job where jobname='ethan-paper-minute-v1' and active),
      'lastSuccess',coalesce(successes,'{}'::jsonb),'completed',coalesce(completed,'[]'::jsonb))
      || coalesce(result,'{"at":null,"status":null,"summary":null}'::jsonb);
  elsif op='claim' then
    update ethan_minute.runs set status='running',account=owner
      where ticket=token and status='pending' and dispatched>now()-interval '45 seconds'
      returning jsonb_build_object('slot',slot) into result;
    return result;
  elsif op in ('ok','partial','failed','verified','skipped','closed') then
    update ethan_minute.runs set status=op,summary=payload
      where ticket=token and account=owner and status='running'
        and (op='failed' or (op='verified')=(slot is null));
    return to_jsonb(found);
  end if;
  return null;
end $$;

revoke all on function ethan_minute.dispatch(boolean) from public, anon, authenticated, service_role;
revoke all on function public.ethan_paper_minute(text,text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.ethan_paper_minute(text,text,uuid,jsonb) to service_role;
notify pgrst, 'reload schema';
