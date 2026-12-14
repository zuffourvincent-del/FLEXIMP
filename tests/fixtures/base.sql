-- Run as the privileged project owner in a dedicated Supabase project.
begin;
create schema if not exists fleximp_private;
revoke all on schema fleximp_private from public, anon, authenticated;
create table if not exists fleximp_private.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'editor', 'viewer'))
);
create table if not exists fleximp_private.state (
  id smallint primary key check (id = 1),
  revision integer not null default 0,
  orders jsonb not null default '[]'::jsonb check (jsonb_typeof(orders) = 'array'),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
insert into fleximp_private.state(id) values (1) on conflict (id) do nothing;
revoke all on all tables in schema fleximp_private from public, anon, authenticated;
alter table fleximp_private.members enable row level security;
alter table fleximp_private.state enable row level security;
-- No policies on private tables: access is only through the checked RPCs below.

create or replace function public.fleximp_get_state()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare member_role text; result jsonb;
begin
  select role into member_role from fleximp_private.members where user_id = auth.uid();
  if member_role is null then
    raise exception using errcode = '42501', message = 'No FLEXIMP membership';
  end if;
  select jsonb_build_object('role', member_role, 'revision', revision, 'orders', orders, 'updated_at', updated_at)
    into result from fleximp_private.state where id = 1;
  return result;
end;
$$;

create or replace function public.fleximp_save_orders(expected_revision integer, proposed_orders jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare member_role text; current_state fleximp_private.state%rowtype; result jsonb;
begin
  select role into member_role from fleximp_private.members where user_id = auth.uid() for share;
  if member_role is null or member_role not in ('admin', 'editor') then
    raise exception using errcode = '42501', message = 'Order editing is not permitted';
  end if;
  if expected_revision is null or expected_revision < 0 or proposed_orders is null
      or jsonb_typeof(proposed_orders) <> 'array' then
    raise exception using errcode = '22023', message = 'Invalid order list';
  end if;
  if jsonb_array_length(proposed_orders) > 5000 or octet_length(proposed_orders::text) > 5000000 then
    raise exception using errcode = '22023', message = 'Order list exceeds workspace limits';
  end if;
  if exists (
    select 1 from jsonb_array_elements(proposed_orders) as item(value)
    where jsonb_typeof(value) <> 'object'
       or coalesce(jsonb_typeof(value->'id'), '') <> 'string'
       or coalesce(jsonb_typeof(value->'ypo'), '') <> 'string'
       or coalesce(jsonb_typeof(value->'supplier'), '') <> 'string'
       or length(btrim(value->>'id')) not between 1 and 128
       or length(btrim(value->>'ypo')) not between 1 and 128
       or length(btrim(value->>'supplier')) not between 1 and 256
  ) then
    raise exception using errcode = '22023', message = 'Every order needs a valid ID, YPO and supplier';
  end if;
  if exists (
    select 1 from jsonb_array_elements(proposed_orders) as item(value)
    group by value->>'id' having count(*) > 1
  ) then
    raise exception using errcode = '22023', message = 'Order IDs must be unique';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(proposed_orders) as item(value)
    cross join lateral jsonb_each(item.value) as field(name, val)
    where case
      when name in ('usd','delayDays') then jsonb_typeof(val) <> 'number'
      when name in ('id','ypo','focus','supplier','origin','payment','mode','etd','baseEta','eta','inHouse','exemption','carrier','buyer','status','paid')
        then jsonb_typeof(val) <> 'string' or length(val #>> '{}') > 1024
      else true
    end
  ) then
    raise exception using errcode = '22023', message = 'One or more order fields are invalid';
  end if;

  select * into current_state from fleximp_private.state where id = 1 for update;
  if current_state.revision <> expected_revision then
    raise exception using errcode = '40001', message = 'Order list changed; reload and review';
  end if;
  if member_role = 'editor' and exists (
    select value->>'id' from jsonb_array_elements(current_state.orders) as previous(value)
    except
    select value->>'id' from jsonb_array_elements(proposed_orders) as proposed(value)
  ) then
    raise exception using errcode = '42501', message = 'Only Admin can delete orders';
  end if;

  update fleximp_private.state as s set
    orders = proposed_orders, revision = s.revision + 1, updated_at = clock_timestamp(),
    updated_by = auth.uid()
  where id = 1 returning jsonb_build_object('role', member_role, 'revision', s.revision,
       'orders', s.orders, 'updated_at', s.updated_at) into result;
  return result;
end;
$$;

create or replace function public.fleximp_members()
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from fleximp_private.members
                 where user_id = auth.uid() and role = 'admin') then
    raise exception using errcode = '42501', message = 'Only Admin can manage access';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('email', u.email, 'role', m.role,
      'self', m.user_id = auth.uid()) order by u.email)
    from fleximp_private.members as m join auth.users as u on u.id = m.user_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fleximp_set_member(member_email text, new_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare target_id uuid;
begin
  -- Serialize access changes so cross-revocations cannot race.
  perform pg_advisory_xact_lock(457813, 1);
  if not exists (select 1 from fleximp_private.members
                 where user_id = auth.uid() and role = 'admin') then
    raise exception using errcode = '42501', message = 'Only Admin can manage access';
  end if;
  if new_role is not null and new_role not in ('admin','editor','viewer') then
    raise exception using errcode = '22023', message = 'Invalid role';
  end if;
  begin
    select id into strict target_id from auth.users where lower(email) = lower(btrim(member_email));
  exception when no_data_found or too_many_rows then
    raise exception using errcode = '22023', message = 'Invite this email in Supabase Authentication first';
  end;
  if target_id = auth.uid() then
    raise exception using errcode = '22023', message = 'You cannot change your own role';
  end if;
  if new_role is null then
    delete from fleximp_private.members where user_id = target_id;
  else
    insert into fleximp_private.members(user_id, role) values (target_id, new_role)
      on conflict (user_id) do update set role = excluded.role;
  end if;
end;
$$;

revoke all on function public.fleximp_get_state() from public, anon, authenticated;
revoke all on function public.fleximp_save_orders(integer,jsonb) from public, anon, authenticated;
revoke all on function public.fleximp_members() from public, anon, authenticated;
revoke all on function public.fleximp_set_member(text,text) from public, anon, authenticated;
grant execute on function public.fleximp_get_state(), public.fleximp_save_orders(integer,jsonb),
  public.fleximp_members(), public.fleximp_set_member(text,text) to authenticated;
commit;
