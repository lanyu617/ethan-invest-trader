-- Fresh install only. scripts/migrate-research-v2.mjs owns the transaction.
-- Collisions fail closed. Roll back before commit on any verification error.
-- After commit, pause v2 send/read paths before revoking the three RPC grants.
-- Keep the immutable archive for reconciliation. No changes to v1 or trading data.
create schema research_private_v2;
revoke all on schema research_private_v2 from public, anon, authenticated, service_role;

create table research_private_v2.request_nonce (
  nonce text primary key check (nonce ~ '^[0-9a-f]{32}$'),
  received_at timestamptz not null default clock_timestamp()
);
create index request_nonce_expiry on research_private_v2.request_nonce(received_at);

-- One policy per storage version. The signed receiver checks every curve,
-- calendar day and statistic before calling the RPC. Also bind the immutable
-- storage key, allowed top-level fields and series identity in the database.
create table research_private_v2.snapshot (
  owner_key text not null check (owner_key ~ '^[0-9a-f]{64}$'),
  symbol text not null check (symbol in (
    'QQQ','TQQQ','QLD','SPXL','SSO','SPYU','MSFT','META','NVDA','GOOGL','TSLA',
    'AMZN','KO','AVGO','BRK/B','LLY','WMT','JPM','V','JNJ','MA','AMD','ORCL'
  )),
  capital integer not null check (capital in (500,2000,10000)),
  window_days integer not null check (window_days in (21,63,126,252)),
  trading_day date not null check (trading_day between date '2025-01-01' and date '2027-12-31'),
  revision integer not null check (revision > 0),
  body_hash text not null check (body_hash ~ '^[0-9a-f]{64}$'),
  payload jsonb not null,
  received_at timestamptz not null default clock_timestamp(),
  primary key (owner_key,symbol,capital,window_days,trading_day,revision),
  check (jsonb_typeof(payload)='object'),
  check ((payload - array['symbol','initialCash','window','asOfTradingDay','startDay',
    'computedAtUtc','revision','inputHash','series']) =
    '{"schemaVersion":2,"kind":"historical","strategySet":"study-daily","modelVersion":"1.0.0",
      "origin":"cash","currency":"USD","basis":"split-adjusted","dividends":"cash-excluded",
      "calendarVersion":"nyse-v1","frequency":"daily","feeBps":10,"slippageBps":0,
      "riskFreePct":0,"warmup":50}'::jsonb),
  check (payload @> jsonb_build_object('symbol',symbol,'initialCash',capital,'window',window_days,
    'asOfTradingDay',trading_day,'revision',revision)),
  check ((jsonb_typeof(payload->'inputHash')='string' and payload->>'inputHash' ~ '^[0-9a-f]{64}$'
    and payload->>'startDay' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    and (payload->>'startDay')::date between date '2025-01-01' and trading_day - 1
    and payload->>'computedAtUtc' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
    and (payload->>'computedAtUtc')::timestamptz >= (trading_day::timestamp at time zone 'UTC')) is true),
  check ((jsonb_typeof(payload->'series')='array' and jsonb_array_length(payload->'series')=8
    and jsonb_path_query_array(payload,'strict $.series[*].id') =
      '["passive","trend","breakout","dip","volatility","recovery","momentum","meanReversion"]'::jsonb
    and jsonb_path_query_array(payload,'strict $.series[*].version') =
      '["1.0.0","1.0.0","1.0.0","1.0.0","1.0.0","1.0.0","1.0.0","1.0.0"]'::jsonb) is true)
);
alter table research_private_v2.request_nonce enable row level security;
alter table research_private_v2.snapshot enable row level security;
revoke all on research_private_v2.request_nonce, research_private_v2.snapshot
  from public, anon, authenticated, service_role;

-- One nonce namespace across v2 probes, owners and all publication slots.
-- Ten minutes spans the entire +/-180 second signed-request validity interval.
create function research_private_v2.claim_v2(p_nonce text,p_sent_at bigint)
returns text language plpgsql security invoker set search_path='' as $$
begin
  if p_nonce is null or p_nonce !~ '^[0-9a-f]{32}$' or p_sent_at is null or
     abs(floor(extract(epoch from clock_timestamp())) - p_sent_at) > 180 then
    return 'expired';
  end if;
  delete from research_private_v2.request_nonce where received_at < clock_timestamp() - interval '10 minutes';
  insert into research_private_v2.request_nonce(nonce) values (p_nonce) on conflict do nothing;
  if not found then return 'replay'; end if;
  return 'ok';
end;
$$;
revoke all on function research_private_v2.claim_v2(text,bigint) from public, anon, authenticated, service_role;

create function public.ethan_research_probe_v2(p_nonce text,p_sent_at bigint)
returns jsonb language sql security definer set search_path='' as $$
  select jsonb_build_object('status',research_private_v2.claim_v2(p_nonce,p_sent_at));
$$;
revoke all on function public.ethan_research_probe_v2(text,bigint) from public, anon, authenticated, service_role;
grant execute on function public.ethan_research_probe_v2(text,bigint) to service_role;

create function public.ethan_research_publish_v2(
  p_nonce text,p_sent_at bigint,p_owner text,p_hash text,p_snapshot jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  claim_result text;
  ticker text;
  cash integer;
  n integer;
  d date;
  rev integer;
  prior_hash text;
  prior_payload jsonb;
begin
  claim_result := research_private_v2.claim_v2(p_nonce,p_sent_at);
  if claim_result <> 'ok' then return jsonb_build_object('status',claim_result); end if;
  ticker := p_snapshot->>'symbol';
  cash := (p_snapshot->>'initialCash')::integer;
  n := (p_snapshot->>'window')::integer;
  d := (p_snapshot->>'asOfTradingDay')::date;
  rev := (p_snapshot->>'revision')::integer;
  -- Same-slot publications serialize. A conflict consumes the nonce. An SQL
  -- exception rolls both records back in the caller's transaction.
  perform pg_advisory_xact_lock(174295716,hashtext(jsonb_build_array(p_owner,ticker,cash,n)::text));
  select body_hash,payload into prior_hash,prior_payload from research_private_v2.snapshot
    where owner_key=p_owner and symbol=ticker and capital=cash and window_days=n
      and trading_day=d and revision=rev;
  if found then
    -- Same input, parameters, identifiers and results on a later recomputation.
    -- Respect the first raw hash and computation time. Never replace the row.
    if (prior_hash=p_hash and prior_payload=p_snapshot) or
       (p_hash ~ '^[0-9a-f]{64}$' and prior_hash<>p_hash
        and p_snapshot->>'computedAtUtc' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
        and prior_payload->>'computedAtUtc'<>p_snapshot->>'computedAtUtc'
        and prior_payload-'computedAtUtc'=p_snapshot-'computedAtUtc') then
      return '{"status":"duplicate"}'::jsonb;
    end if;
    return '{"status":"conflict"}'::jsonb;
  end if;
  insert into research_private_v2.snapshot(owner_key,symbol,capital,window_days,trading_day,revision,body_hash,payload)
    values(p_owner,ticker,cash,n,d,rev,p_hash,p_snapshot);
  if exists (select 1 from research_private_v2.snapshot
    where owner_key=p_owner and symbol=ticker and capital=cash and window_days=n
      and (trading_day,revision) > (d,rev)) then
    return '{"status":"historical"}'::jsonb;
  end if;
  return '{"status":"published"}'::jsonb;
end;
$$;
revoke all on function public.ethan_research_publish_v2(text,bigint,text,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.ethan_research_publish_v2(text,bigint,text,text,jsonb) to service_role;

create function public.ethan_research_latest_v2(p_owner text,p_symbol text,p_capital integer,p_window integer)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('snapshot',(
    select payload from research_private_v2.snapshot
      where owner_key=p_owner and symbol=p_symbol and capital=p_capital and window_days=p_window
      order by trading_day desc,revision desc limit 1
  ));
$$;
revoke all on function public.ethan_research_latest_v2(text,text,integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.ethan_research_latest_v2(text,text,integer,integer) to service_role;
notify pgrst, 'reload schema';
