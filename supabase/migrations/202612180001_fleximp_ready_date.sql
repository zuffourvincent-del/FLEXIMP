begin;

-- Store the optional supplier Ready Date in the existing order payload.
-- No orders or permissions are changed by this migration.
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
      when name = 'readyDate' then jsonb_typeof(val) <> 'string'
        or (val #>> '{}' <> '' and (val #>> '{}' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          or not pg_catalog.pg_input_is_valid(val #>> '{}', 'date')))
      when name = 'followUpOwner' then jsonb_typeof(val) <> 'string' or length(val #>> '{}') > 254
      when name = 'nextAction' then jsonb_typeof(val) <> 'string' or length(val #>> '{}') > 300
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

  -- Older tabs omit these fields entirely. Keep existing values in that case.
  -- An explicit empty string from the current app clears the corresponding field.
  select coalesce(jsonb_agg(
    jsonb_strip_nulls(jsonb_build_object('followUpOwner', old.value -> 'followUpOwner',
                                         'nextAction', old.value -> 'nextAction',
                                         'readyDate', old.value -> 'readyDate')) || item.value
    order by item.ordinality), '[]'::jsonb)
    into proposed_orders
    from jsonb_array_elements(proposed_orders) with ordinality as item(value, ordinality)
    left join jsonb_array_elements(current_state.orders) as old(value)
      on old.value ->> 'id' = item.value ->> 'id';
  if octet_length(proposed_orders::text) > 5000000 then
    raise exception using errcode = '22023', message = 'Order list exceeds workspace limits';
  end if;

  update fleximp_private.state as s set
    orders = proposed_orders, revision = s.revision + 1, updated_at = clock_timestamp(),
    updated_by = auth.uid()
  where id = 1 returning jsonb_build_object('role', member_role, 'revision', s.revision,
       'orders', s.orders, 'updated_at', s.updated_at) into result;
  return result;
end;
$$;

commit;
