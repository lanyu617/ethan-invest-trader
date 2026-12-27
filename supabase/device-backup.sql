-- A single opaque, manually created snapshot per broker account. Never part
-- of the regular state response, and never exposed through the table API.
create schema if not exists trader_device;
revoke all on schema trader_device from public,anon,authenticated,service_role;
create table if not exists trader_device.copies(
  account text primary key,
  revision uuid not null,
  saved_at timestamptz not null,
  envelope text not null check(length(envelope) between 60 and 2000000)
);
alter table trader_device.copies enable row level security;
revoke all on trader_device.copies from public,anon,authenticated,service_role;

create or replace function public.ethan_device_copy(owner_key text,action_name text,expected uuid,contents text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved trader_device.copies%rowtype;
begin
  if owner_key is null or owner_key='' then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('trader-copy:'||owner_key,0));
  select * into saved from trader_device.copies where account=owner_key;
  if action_name='save' then
    if saved.revision is distinct from expected then return null; end if;
    insert into trader_device.copies values(owner_key,gen_random_uuid(),clock_timestamp(),contents)
    on conflict (account) do update set revision=excluded.revision,
      saved_at=excluded.saved_at,envelope=excluded.envelope returning * into saved;
  elsif action_name='remove' then
    if expected is null or saved.revision is distinct from expected then return null; end if;
    delete from trader_device.copies where account=owner_key;
    return '{}'::jsonb;
  elsif action_name not in ('info','read') then return null;
  end if;
  if saved.revision is null then return '{}'::jsonb; end if;
  return jsonb_strip_nulls(jsonb_build_object('revision',saved.revision,'at',saved.saved_at,
    'envelope',case when action_name='read' then saved.envelope end));
end $$;
revoke all on function public.ethan_device_copy(text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.ethan_device_copy(text,text,uuid,text) to service_role;
notify pgrst,'reload schema';
