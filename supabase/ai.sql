-- Additive migration: fees only. Never store prompts, reports, positions or news.
begin;
create table if not exists public.ethan_ai_usage (
  id uuid primary key,
  month text not null check(month ~ '^\d{4}-\d{2}$'),
  created_at timestamptz not null default now(),
  status text not null default 'pending' check(status in ('pending','complete','failed','uncertain')),
  reserved bigint not null check(reserved between 1 and 9000000),
  charged bigint check(charged >= 0),
  usage jsonb not null default '{}'::jsonb
);
create index if not exists ethan_ai_usage_month on public.ethan_ai_usage(month);
alter table public.ethan_ai_usage enable row level security;
revoke all on public.ethan_ai_usage from public,anon,authenticated;
grant all on public.ethan_ai_usage to service_role;

create or replace function public.ethan_ai_status() returns jsonb
language sql security invoker set search_path = '' as $$
  with sums as (
    select coalesce(sum(charged),0) spent,
      coalesce(sum(case when charged is null then reserved else 0 end),0) reserved
    from public.ethan_ai_usage where month=to_char(now() at time zone 'Asia/Shanghai','YYYY-MM')
  ) select jsonb_build_object('month',to_char(now() at time zone 'Asia/Shanghai','YYYY-MM'),
    'spent',spent,'reserved',reserved,'remaining',greatest(0,99000000-spent-reserved),'limit',100000000,
    'recent',coalesce((select jsonb_agg(row_to_json(r)) from (
      select id,created_at as at,case when status='pending' and created_at<now()-interval '5 minutes' then 'uncertain' else status end status,
      coalesce(charged,reserved) amount from public.ethan_ai_usage order by created_at desc limit 20
    ) r),'[]'::jsonb)) from sums;
$$;
create or replace function public.ethan_ai_reserve(request_id uuid, amount bigint) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare period text:=to_char(now() at time zone 'Asia/Shanghai','YYYY-MM'); used bigint;
begin
  perform pg_advisory_xact_lock(726193864);
  if amount is null or amount not in (200000,9000000) then raise exception 'Invalid reservation'; end if;
  if exists(select 1 from public.ethan_ai_usage where id=request_id) then return jsonb_build_object('ok',false,'reason','duplicate'); end if;
  if exists(select 1 from public.ethan_ai_usage where status='pending' and created_at>now()-interval '5 minutes') then return jsonb_build_object('ok',false,'reason','busy'); end if;
  select coalesce(sum(coalesce(charged,reserved)),0) into used from public.ethan_ai_usage where month=period;
  if used+amount>99000000 then return jsonb_build_object('ok',false,'reason','budget'); end if;
  insert into public.ethan_ai_usage(id,month,reserved) values(request_id,period,amount);
  return jsonb_build_object('ok',true);
end $$;
create or replace function public.ethan_ai_settle(request_id uuid, amount bigint, outcome text, counts jsonb) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(726193864);
  if outcome is null or outcome not in ('complete','failed','uncertain') or amount is null or amount<0 then raise exception 'Invalid settlement'; end if;
  -- Unknown charges keep their reservation indefinitely, including timeouts.
  update public.ethan_ai_usage set charged=case when outcome='uncertain' then null else amount end,
    status=outcome,usage=jsonb_build_object('inputTokens',counts->'inputTokens','outputTokens',counts->'outputTokens','searches',counts->'searches')
    where id=request_id and status in ('pending','uncertain');
  return found;
end $$;
revoke all on function public.ethan_ai_status(),public.ethan_ai_reserve(uuid,bigint),public.ethan_ai_settle(uuid,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function public.ethan_ai_status(),public.ethan_ai_reserve(uuid,bigint),public.ethan_ai_settle(uuid,bigint,text,jsonb) to service_role;
commit;
