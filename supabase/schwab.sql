-- Separate from the ledger and market jobs. No broker identifiers, credentials or snapshots in plaintext.
create schema if not exists ethan_schwab;
revoke all on schema ethan_schwab from public, anon, authenticated;
create table if not exists ethan_schwab.connections (
  account text primary key, sealed text, active boolean not null default false,
  lease uuid, until_at timestamptz, last_save timestamptz
);
create table if not exists ethan_schwab.tickets (
  ticket uuid primary key default gen_random_uuid(), issued timestamptz not null default now(),
  probe boolean not null, request_id bigint, claimed_by text, claimed_at timestamptz
);
revoke all on all tables in schema ethan_schwab from public, anon, authenticated;
alter table ethan_schwab.connections enable row level security;
alter table ethan_schwab.tickets enable row level security;

create or replace function ethan_schwab.dispatch(probe_only boolean default false)
returns bigint language plpgsql security definer set search_path='' as $$
declare nonce uuid; rid bigint;
begin
  delete from ethan_schwab.tickets where issued < now() - interval '1 day';
  if not probe_only and not exists(select 1 from ethan_schwab.connections where active) then return null; end if;
  insert into ethan_schwab.tickets(probe) values(probe_only) returning ticket into nonce;
  select net.http_post(
    url:='https://ethaninvesttrader.vercel.app/api/cron/schwab',
    headers:='{"Content-Type":"application/json"}'::jsonb,
    body:=jsonb_build_object('ticket',nonce), timeout_milliseconds:=115000
  ) into rid;
  update ethan_schwab.tickets set request_id=rid where ticket=nonce;
  return rid;
end $$;

create or replace function public.ethan_schwab(op text, owner text, token uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare data jsonb;
begin
  if owner is null or owner !~ '^[0-9a-f]{64}$' then return null; end if;
  if op='claim' then
    update ethan_schwab.tickets set claimed_by=owner, claimed_at=now()
      where ticket=token and claimed_at is null and issued>now()-interval '90 seconds'
      returning jsonb_build_object('probe',probe) into data;
    return data;
  elsif op='ready' then
    return to_jsonb(exists(select 1 from cron.job where jobname='ethan-schwab-read-v1' and active)
      and exists(select 1 from ethan_schwab.connections where account=owner));
  elsif op='read' then
    select jsonb_build_object('sealed',sealed) into data from ethan_schwab.connections where account=owner;
    return data;
  elsif op='disconnect' then
    -- Invalidate active workers too, so an old response cannot undo a disconnect.
    update ethan_schwab.connections set active=false,sealed=null,lease=null,until_at=null,last_save=null where account=owner;
    return to_jsonb(found);
  elsif op='lock' and token is not null then
    update ethan_schwab.connections set lease=token,until_at=now()+interval '150 seconds'
      where account=owner and (lease is null or until_at<=now())
      returning jsonb_build_object('sealed',sealed) into data;
    return data;
  elsif op='save' and jsonb_typeof(payload->'active')='boolean'
      and length(payload->>'sealed') between 40 and 6000000 then
    update ethan_schwab.connections set sealed=payload->>'sealed',active=(payload->>'active')::boolean,last_save=now()
      where account=owner and lease=token and until_at>now();
    return to_jsonb(found);
  elsif op='release' then
    update ethan_schwab.connections set lease=null,until_at=null where account=owner and lease=token;
    return to_jsonb(found);
  end if;
  return null;
end $$;
revoke all on function ethan_schwab.dispatch(boolean) from public,anon,authenticated;
revoke all on function public.ethan_schwab(text,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.ethan_schwab(text,text,uuid,jsonb) to service_role;
notify pgrst, 'reload schema';
