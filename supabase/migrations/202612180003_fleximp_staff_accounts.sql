begin;
create or replace function public.fleximp_staff_password_target(p_email text)
returns uuid language plpgsql security definer set search_path = '' as $staff$
declare actor_role text; result uuid;
begin
  select role into actor_role from fleximp_private.members where user_id = auth.uid() for share;
  if actor_role is distinct from 'admin' then
    raise exception using errcode = '42501', message = 'Admin access required';
  end if;
  select m.user_id into result from fleximp_private.members m
    join auth.users u on u.id = m.user_id
    where lower(u.email) = lower(btrim(p_email)) and m.role in ('editor','viewer')
      and not u.is_anonymous and u.id <> auth.uid();
  return result;
end;
$staff$;
revoke all on function public.fleximp_staff_password_target(text) from public, anon, authenticated;
grant execute on function public.fleximp_staff_password_target(text) to authenticated;
commit;
