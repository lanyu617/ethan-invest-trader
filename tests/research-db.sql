-- psql -X -f tests/research-db.sql in a disposable, empty PostgreSQL 16
-- cluster as its bootstrap owner only. Existing role names deliberately fail.
\set ON_ERROR_STOP on
begin;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
\ir ../supabase/research.sql
\ir ../supabase/research.sql

do $$
declare
  r name;
  sig text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_schema_privilege(r,'research_private','USAGE,CREATE')
       or has_function_privilege(r,'research_private.claim_v1(text,bigint)','EXECUTE')
       or has_table_privilege(r,'research_private.snapshot','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
       or has_table_privilege(r,'research_private.request_nonce','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      then raise exception 'Unexpected direct access'; end if;
    foreach sig in array array['public.ethan_research_publish_v1(text,text,bigint,text,jsonb)',
      'public.ethan_research_latest_v1(text,integer)','public.ethan_research_probe_v1(text,bigint)'] loop
      if has_function_privilege(r,sig,'EXECUTE') is distinct from (r='service_role')
        then raise exception 'Unexpected RPC grants'; end if;
    end loop;
  end loop;
  if (select count(*) from pg_class where relnamespace='research_private'::regnamespace
      and relname in ('snapshot','request_nonce') and relrowsecurity) <> 2
    then raise exception 'RLS missing'; end if;
end;
$$;

set local role service_role;
do $$
declare
  t bigint := floor(extract(epoch from clock_timestamp()))::bigint;
  account_a text := repeat('a',64);
  account_b text := repeat('b',64);
  h text := repeat('1',64);
  other_hash text := repeat('2',64);
  -- Compact transport fixture for DB invariants only. Full curve validation
  -- runs before RPC, covered separately by the TypeScript contract tests.
  sample jsonb := '{"kind":"historical","schemaVersion":1,"strategySet":"tqqq-daily",
    "modelVersion":"1.0.0","origin":"cash","basis":"split-adjusted","calendarVersion":"nyse-v1",
    "window":21,"asOfTradingDay":"2026-12-11","startDay":"2026-11-12","revision":1,
    "computedAtUtc":"2026-12-11T22:00:00Z","series":[{},{},{},{},{},{}]}'::jsonb
    || jsonb_build_object('inputHash',repeat('c',64));
  corrected jsonb := sample || '{"revision":2}'::jsonb;
  older jsonb := sample || '{"asOfTradingDay":"2026-12-10","revision":912}'::jsonb;
  empty_result jsonb := '{"snapshot":null}';
begin
  if public.ethan_research_probe_v1(repeat('a',32),t) is distinct from '{"status":"ok"}'::jsonb
    then raise exception 'Probe rejected'; end if;
  if public.ethan_research_latest_v1(account_a,21) is distinct from empty_result
    then raise exception 'Probe wrote snapshot'; end if;
  if public.ethan_research_publish_v1(account_a,repeat('a',32),t,h,sample)->>'status' is distinct from 'replay'
    then raise exception 'Cross-endpoint replay'; end if;
  if public.ethan_research_probe_v1(repeat('b',32),t-181)->>'status' is distinct from 'expired'
    then raise exception 'Accepted stale timestamp'; end if;
  if public.ethan_research_publish_v1(account_a,repeat('1',32),t,h,sample)->>'status' is distinct from 'published'
    then raise exception 'First publish failed'; end if;
  if public.ethan_research_publish_v1(account_a,repeat('2',32),t,h,sample)->>'status' is distinct from 'duplicate'
    then raise exception 'Retry failed'; end if;
  if public.ethan_research_publish_v1(account_a,repeat('3',32),t,other_hash,sample)->>'status' is distinct from 'conflict'
    then raise exception 'Changed hash accepted'; end if;
  if public.ethan_research_probe_v1(repeat('3',32),t)->>'status' is distinct from 'replay'
    then raise exception 'Conflict did not consume nonce'; end if;
  if public.ethan_research_publish_v1(account_a,repeat('4',32),t,other_hash,corrected)->>'status' is distinct from 'published'
    then raise exception 'Revision rejected'; end if;
  if public.ethan_research_publish_v1(account_a,repeat('5',32),t,h,older)->>'status' is distinct from 'historical'
    then raise exception 'Earlier day unexpectedly promoted'; end if;
  if public.ethan_research_latest_v1(account_a,21) is distinct from jsonb_build_object('snapshot',corrected)
    then raise exception 'Latest regressed'; end if;
  if public.ethan_research_latest_v1(account_b,21) is distinct from empty_result
     or public.ethan_research_latest_v1(account_a,63) is distinct from empty_result
    then raise exception 'Owner or window isolation failed'; end if;
  begin
    perform public.ethan_research_publish_v1(account_b,repeat('6',32),t,h,sample || '{"series":[]}'::jsonb);
    raise exception 'Incomplete set accepted';
  exception when check_violation then null;
  end;
  if public.ethan_research_publish_v1(account_b,repeat('6',32),t,h,sample)->>'status' is distinct from 'published'
    then raise exception 'Failed write did not roll back atomically'; end if;
end;
$$;
reset role;
do $$
begin
  if (select count(*) from research_private.snapshot) <> 4
    then raise exception 'Expected four immutable records'; end if;
  if (select count(*) from research_private.request_nonce) <> 7
    then raise exception 'Nonce count inconsistent'; end if;
end;
$$;
rollback;
