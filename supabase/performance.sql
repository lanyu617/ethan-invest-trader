-- Long-lived simulations. Only the application server supplies the account key.
create schema if not exists ethan_paper;
revoke all on schema ethan_paper from public, anon, authenticated, service_role;

create table if not exists ethan_paper.engines (
  account text primary key,
  revision bigint not null check (revision > 0),
  state jsonb not null check (jsonb_typeof(state) = 'object')
);
create table if not exists ethan_paper.sessions (
  account text not null references ethan_paper.engines(account),
  session_day date not null check (isfinite(session_day)),
  point jsonb not null check (jsonb_typeof(point) = 'object'),
  detail jsonb not null check (jsonb_typeof(detail) = 'object'),
  bars jsonb not null check (jsonb_typeof(bars) = 'array'),
  primary key (account, session_day)
);
alter table ethan_paper.engines enable row level security;
alter table ethan_paper.sessions enable row level security;
revoke all on ethan_paper.engines, ethan_paper.sessions from public, anon, authenticated, service_role;

create or replace function public.ethan_performance(op text, owner text, payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  expected bigint;
  result jsonb;
begin
  if op='ready' then
    return to_jsonb(to_regclass('ethan_paper.engines') is not null and to_regclass('ethan_paper.sessions') is not null);
  end if;
  if owner is null or btrim(owner)='' then raise exception 'Missing simulation owner'; end if;

  if op='read' then
    select jsonb_build_object('revision',revision,'state',state) into result
      from ethan_paper.engines where account=owner;
    return coalesce(result,'{"revision":0,"state":null}'::jsonb);
  elsif op='save' then
    if jsonb_typeof(payload->'revision') is distinct from 'number' or
       payload->>'revision' !~ '^[0-9]+$' or
       jsonb_typeof(payload->'state') is distinct from 'object' or
       jsonb_typeof(payload->'days') is distinct from 'array' then
      raise exception 'Invalid simulation snapshot';
    end if;
    expected:=(payload->>'revision')::bigint;
    -- Serialize the first insert as well as retries, rejecting a stale checkpoint
    -- before touching any session. Invalid session rows roll back this entire call.
    perform pg_advisory_xact_lock(726193866,hashtext(owner));
    if expected=0 then
      insert into ethan_paper.engines(account,revision,state) values(owner,1,payload->'state')
        on conflict (account) do nothing;
    else
      update ethan_paper.engines set revision=revision+1, state=payload->'state'
        where account=owner and revision=expected;
    end if;
    if not found then return 'false'::jsonb; end if;
    insert into ethan_paper.sessions(account,session_day,point,detail,bars)
      select owner,case when item->>'day' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (item->>'day')::date end,
        item->'point',item->'detail',item->'bars'
      from jsonb_array_elements(payload->'days') as rows(item)
      on conflict (account,session_day) do update set
        point=excluded.point, detail=excluded.detail, bars=excluded.bars;
    return 'true'::jsonb;
  elsif op='history' then
    -- Keep the complete equity curve, but limit the heavier execution breakdown.
    return jsonb_build_object(
      'points',coalesce((select jsonb_agg(point order by session_day)
        from ethan_paper.sessions where account=owner),'[]'::jsonb),
      'details',coalesce((select jsonb_agg(detail order by session_day desc) from (
        select detail,session_day from ethan_paper.sessions where account=owner
        order by session_day desc limit 30
      ) recent),'[]'::jsonb)
    );
  elsif op='detail' then
    select jsonb_build_object('detail',detail,'bars',bars) into result from ethan_paper.sessions
      where account=owner and session_day=(payload->>'day')::date;
    return result;
  end if;
  raise exception 'Invalid simulation operation';
end $$;

revoke all on function public.ethan_performance(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.ethan_performance(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
