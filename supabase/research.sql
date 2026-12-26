-- Caller owns the transaction. Apply this entire file inside BEGIN, check
-- privileges and probes, then COMMIT or ROLLBACK. No scheduled jobs or ledger DDL.
-- To roll back after commit, pause the sender, set RESEARCH_READ_DISABLED=1
-- and revert the routes. Revoke the three EXECUTEs below from service_role
-- if decommissioning. Retain the append-only archive for reconciliation.
create schema if not exists research_private;
revoke all on schema research_private from public, anon, authenticated, service_role;

create table if not exists research_private.request_nonce (
  nonce text primary key check (nonce ~ '^[0-9a-f]{32}$'),
  received_at timestamptz not null default clock_timestamp()
);
create index if not exists research_nonce_expiry on research_private.request_nonce(received_at);

-- The single v1 family has one fixed strategy set, model, basis and origin.
-- A backward scan of the primary key is the latest pointer. No mutable copy.
create table if not exists research_private.snapshot (
  owner_key text not null check (owner_key ~ '^[0-9a-f]{64}$'),
  window_days integer not null check (window_days in (21,63,126,252)),
  trading_day date not null check (isfinite(trading_day)),
  revision bigint not null check (revision between 1 and 9007199254740991),
  body_hash text not null check (body_hash ~ '^[0-9a-f]{64}$'),
  payload jsonb not null,
  received_at timestamptz not null default clock_timestamp(),
  primary key (owner_key,window_days,trading_day,revision),
  check (payload @> '{"schemaVersion":1,"kind":"historical","strategySet":"tqqq-daily",
    "modelVersion":"1.0.0","origin":"cash","calendarVersion":"nyse-v1","basis":"split-adjusted"}'::jsonb),
  check (payload ?& array['window','asOfTradingDay','revision','series','computedAtUtc','startDay','inputHash']),
  check (jsonb_typeof(payload->'series')='array' and jsonb_array_length(payload->'series')=6),
  check (not (payload ?| array['owner','account','owner_key','accountKey']))
);
alter table research_private.request_nonce enable row level security;
alter table research_private.snapshot enable row level security;
revoke all on research_private.request_nonce, research_private.snapshot from public, anon, authenticated, service_role;

-- One machine signer. Nonces are global across owners and probe/publication.
-- Ten minutes comfortably outlast the full +/-180 s acceptance interval.
create or replace function research_private.claim_v1(p_nonce text, p_sent_at bigint)
returns text language plpgsql security invoker set search_path='' as $$
begin
  if p_nonce is null or p_nonce !~ '^[0-9a-f]{32}$' or p_sent_at is null or
     abs(floor(extract(epoch from clock_timestamp())) - p_sent_at) > 180 then
    return 'expired';
  end if;
  delete from research_private.request_nonce where received_at < clock_timestamp() - interval '10 minutes';
  insert into research_private.request_nonce(nonce) values (p_nonce) on conflict do nothing;
  if not found then return 'replay'; end if;
  return 'ok';
end;
$$;
revoke all on function research_private.claim_v1(text,bigint) from public, anon, authenticated, service_role;

create or replace function public.ethan_research_probe_v1(p_nonce text, p_sent_at bigint)
returns jsonb language sql security definer set search_path='' as $$
  select jsonb_build_object('status',research_private.claim_v1(p_nonce,p_sent_at));
$$;
revoke all on function public.ethan_research_probe_v1(text,bigint) from public, anon, authenticated, service_role;
grant execute on function public.ethan_research_probe_v1(text,bigint) to service_role;

create or replace function public.ethan_research_publish_v1(
  p_owner text, p_nonce text, p_sent_at bigint, p_hash text, p_snapshot jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  claim_result text;
  n integer;
  d date;
  rev bigint;
  prior_hash text;
begin
  claim_result := research_private.claim_v1(p_nonce,p_sent_at);
  if claim_result <> 'ok' then return jsonb_build_object('status',claim_result); end if;
  n := (p_snapshot->>'window')::integer;
  d := (p_snapshot->>'asOfTradingDay')::date;
  rev := (p_snapshot->>'revision')::bigint;
  -- Serialize only the same account/window. Conflicts consume the nonce,
  -- while an unexpected SQL failure rolls back both writes.
  perform pg_advisory_xact_lock(174295714,hashtext(p_owner || ':' || n::text));
  select body_hash into prior_hash from research_private.snapshot
    where owner_key=p_owner and window_days=n and trading_day=d and revision=rev;
  if found then
    return jsonb_build_object('status',case when prior_hash=p_hash then 'duplicate' else 'conflict' end);
  end if;
  insert into research_private.snapshot(owner_key,window_days,trading_day,revision,body_hash,payload)
    values(p_owner,n,d,rev,p_hash,p_snapshot);
  if exists (select 1 from research_private.snapshot
    where owner_key=p_owner and window_days=n and (trading_day,revision) > (d,rev)) then
    return '{"status":"historical"}'::jsonb;
  end if;
  return '{"status":"published"}'::jsonb;
end;
$$;
revoke all on function public.ethan_research_publish_v1(text,text,bigint,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.ethan_research_publish_v1(text,text,bigint,text,jsonb) to service_role;

create or replace function public.ethan_research_latest_v1(p_owner text,p_window integer)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('snapshot',(
    select payload from research_private.snapshot
      where owner_key=p_owner and window_days=p_window
      order by trading_day desc,revision desc limit 1
  ));
$$;
revoke all on function public.ethan_research_latest_v1(text,integer) from public, anon, authenticated, service_role;
grant execute on function public.ethan_research_latest_v1(text,integer) to service_role;
notify pgrst, 'reload schema';
