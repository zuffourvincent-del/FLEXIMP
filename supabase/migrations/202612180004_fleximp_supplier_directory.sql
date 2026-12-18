begin;

create table if not exists fleximp_private.supplier_directory (
  name_key text primary key,
  display_name text not null check (char_length(display_name) between 1 and 256),
  check (name_key = lower(btrim(display_name)))
);
alter table fleximp_private.supplier_directory enable row level security;
revoke all on table fleximp_private.supplier_directory from public, anon, authenticated;

create or replace function public.fleximp_get_state()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare member_role text; result jsonb;
begin
  select role into member_role from fleximp_private.members where user_id = auth.uid();
  if member_role is null then
    raise exception using errcode = '42501', message = 'No FLEXIMP membership';
  end if;
  select jsonb_build_object('role', member_role, 'revision', revision, 'orders', orders, 'updated_at', updated_at,
    'supplier_names', (select coalesce(jsonb_agg(d.display_name order by d.name_key), '[]'::jsonb)
      from fleximp_private.supplier_directory d))
    into result from fleximp_private.state where id = 1;
  return result;
end;
$$;
revoke all on function public.fleximp_get_state() from public, anon, authenticated;
grant execute on function public.fleximp_get_state() to authenticated;

commit;
