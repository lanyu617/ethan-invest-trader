-- Reuse only the app owner's opted-in devices. Never expose endpoints to the browser.
create or replace function public.ethan_reminder_devices(owner text)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(subscription), '[]'::jsonb)
  from ethan_alert.devices where account=owner
$$;
revoke all on function public.ethan_reminder_devices(text) from public,anon,authenticated;
grant execute on function public.ethan_reminder_devices(text) to service_role;
notify pgrst, 'reload schema';
