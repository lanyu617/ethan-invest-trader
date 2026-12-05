-- Run once in the Supabase SQL Editor. Only the server service_role may access these objects.
begin;
create table if not exists public.ethan_state (
  id boolean primary key default true check(id),
  state jsonb,
  version bigint not null default 0
);
insert into public.ethan_state(id) values(true) on conflict do nothing;
create table if not exists public.ethan_sessions (
  token_hash text primary key,
  account_key text not null,
  expires_at bigint not null
);
create table if not exists public.ethan_login_guard (
  id boolean primary key default true check(id),
  attempts integer not null,
  until_at timestamptz not null
);
alter table public.ethan_state enable row level security;
alter table public.ethan_sessions enable row level security;
alter table public.ethan_login_guard enable row level security;
revoke all on public.ethan_state, public.ethan_sessions, public.ethan_login_guard from public, anon, authenticated;
grant all on public.ethan_state, public.ethan_sessions, public.ethan_login_guard to service_role;

create or replace function public.ethan_login_attempt() returns boolean
language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  insert into public.ethan_login_guard(id,attempts,until_at) values(true,1,now()+interval '15 minutes')
  on conflict(id) do update set
    attempts=case when public.ethan_login_guard.until_at<=now() then 1 else least(public.ethan_login_guard.attempts+1,1000) end,
    until_at=case when public.ethan_login_guard.until_at<=now() then now()+interval '15 minutes' else public.ethan_login_guard.until_at end
  returning attempts into n;
  return n<=10;
end $$;

create or replace function public.ethan_session_create(token_hash text,account_key text,expires_at bigint) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.ethan_sessions s where s.expires_at<=(extract(epoch from now())*1000)::bigint;
  insert into public.ethan_sessions values(token_hash,account_key,expires_at);
  return true;
end $$;
create or replace function public.ethan_session_get(token_hash text) returns jsonb
language sql security invoker set search_path = '' as $$
  select jsonb_build_object('account_key',s.account_key,'expires_at',s.expires_at)
  from public.ethan_sessions s where s.token_hash=$1;
$$;
create or replace function public.ethan_session_delete(token_hash text) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.ethan_sessions s where s.token_hash=$1;
  return true;
end $$;
create or replace function public.ethan_state_get() returns jsonb
language sql security invoker set search_path = '' as $$
  select jsonb_build_object('state',s.state,'version',s.version) from public.ethan_state s where id=true;
$$;
create or replace function public.ethan_state_save(expected_version bigint,new_state jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare result jsonb;
begin
  update public.ethan_state s set state=new_state,version=s.version+1 where id=true and version=expected_version
  returning jsonb_build_object('state',s.state,'version',s.version) into result;
  return result;
end $$;

revoke all on function public.ethan_login_attempt(),public.ethan_session_create(text,text,bigint),public.ethan_session_get(text),public.ethan_session_delete(text),public.ethan_state_get(),public.ethan_state_save(bigint,jsonb) from public,anon,authenticated;
grant execute on function public.ethan_login_attempt(),public.ethan_session_create(text,text,bigint),public.ethan_session_get(text),public.ethan_session_delete(text),public.ethan_state_get(),public.ethan_state_save(bigint,jsonb) to service_role;
commit;
