begin;

-- Additive: no rows are rewritten, and the existing authenticated save/lock
-- and RLS grants stay unchanged. Grams keep three-place kg sums exact.
create or replace function fleximp_private.valid_order_split(p_split jsonb)
returns boolean language plpgsql immutable set search_path = '' as $fn$
declare
  shipped numeric := 0;
  n numeric;
  r numeric;
  e jsonb;
begin
  if jsonb_typeof(p_split) is distinct from 'object'
      or (p_split - array['orderedGrams','legs']) <> '{}'::jsonb
      or jsonb_typeof(p_split->'orderedGrams') is distinct from 'number'
      or jsonb_typeof(p_split->'legs') is distinct from 'array' then return false; end if;
  if p_split->>'orderedGrams' !~ '^[0-9]{1,12}$'
      or (p_split->>'orderedGrams')::numeric <= 0
      or jsonb_array_length(p_split->'legs') > 20 then return false; end if;
  for e in select value from jsonb_array_elements(p_split->'legs') loop
    if jsonb_typeof(e) is distinct from 'object'
      or (e - array['id','ref','mode','etd','eta','shippedGrams','receivedGrams']) <> '{}'::jsonb
      or jsonb_typeof(e->'id') is distinct from 'string'
      or e->>'id' !~ '^[a-z0-9-]{1,64}$'
      or jsonb_typeof(e->'ref') is distinct from 'string'
      or length(btrim(e->>'ref')) not between 1 and 80
      or length(e->>'ref') > 80
      or jsonb_typeof(e->'mode') is distinct from 'string'
      or e->>'mode' not in ('SEA','AIR','COU')
      or jsonb_typeof(e->'etd') is distinct from 'string'
      or jsonb_typeof(e->'eta') is distinct from 'string'
      or jsonb_typeof(e->'shippedGrams') is distinct from 'number'
      or jsonb_typeof(e->'receivedGrams') is distinct from 'number'
      or e->>'shippedGrams' !~ '^[0-9]{1,12}$'
      or e->>'receivedGrams' !~ '^[0-9]{1,12}$'
      then return false; end if;
    if ((e->>'etd') <> '' and ((e->>'etd') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          or not pg_catalog.pg_input_is_valid(e->>'etd','date')))
      or ((e->>'eta') <> '' and ((e->>'eta') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          or not pg_catalog.pg_input_is_valid(e->>'eta','date')))
      or ((e->>'etd') <> '' and (e->>'eta') <> '' and (e->>'etd') > (e->>'eta'))
      then return false; end if;
    n := (e->>'shippedGrams')::numeric;
    r := (e->>'receivedGrams')::numeric;
    if r > n then return false; end if;
    shipped := shipped + n;
  end loop;
  if exists (select 1 from jsonb_array_elements(p_split->'legs') l(value)
             group by l.value->>'id' having count(*) > 1) then return false; end if;
  return shipped <= (p_split->>'orderedGrams')::numeric;
end;
$fn$;
revoke all on function fleximp_private.valid_order_split(jsonb) from public, anon, authenticated;

create or replace function fleximp_private.split_audit_value(p_split jsonb, p_dates boolean, p_compare boolean default false)
returns text language sql immutable set search_path = '' as $fn$
  select case when p_split is null then null when p_dates then
    (select string_agg(concat(case when p_compare then l.value->>'id' else l.value->>'ref' end, ': ETD ', nullif(l.value->>'etd',''), ' / ETA ', nullif(l.value->>'eta','')),
                       '; ' order by l.value->>'id')
       from jsonb_array_elements(coalesce(p_split->'legs','[]'::jsonb)) l(value)
      where l.value->>'etd' <> '' or l.value->>'eta' <> '')
  else
    concat(((p_split->>'orderedGrams')::numeric / 1000)::numeric(15,3), ' kg ordered',
      (select string_agg(concat('; ', l.value->>'ref', ' ', l.value->>'mode', ': ',
                ((l.value->>'shippedGrams')::numeric / 1000)::numeric(15,3), ' kg shipped / ',
                ((l.value->>'receivedGrams')::numeric / 1000)::numeric(15,3), ' kg received'),
            '' order by l.value->>'id')
        from jsonb_array_elements(coalesce(p_split->'legs','[]'::jsonb)) l(value)))
  end;
$fn$;
revoke all on function fleximp_private.split_audit_value(jsonb,boolean,boolean) from public, anon, authenticated;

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
      when name = 'split' then not fleximp_private.valid_order_split(val)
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
                                         'readyDate', old.value -> 'readyDate',
                                         'split', old.value -> 'split')) || item.value
    order by item.ordinality), '[]'::jsonb)
    into proposed_orders
    from jsonb_array_elements(proposed_orders) with ordinality as item(value, ordinality)
    left join jsonb_array_elements(current_state.orders) as old(value)
      on old.value ->> 'id' = item.value ->> 'id';
  if member_role = 'editor' and exists (
    select 1 from jsonb_array_elements(current_state.orders) old_order(value)
    cross join lateral jsonb_array_elements(coalesce(old_order.value->'split'->'legs','[]'::jsonb)) old_leg(value)
    where (old_leg.value->>'shippedGrams')::numeric > 0
       and not exists (
         select 1 from jsonb_array_elements(proposed_orders) new_order(value)
         cross join lateral jsonb_array_elements(coalesce(new_order.value->'split'->'legs','[]'::jsonb)) new_leg(value)
         where new_order.value->>'id' = old_order.value->>'id' and new_leg.value->>'id' = old_leg.value->>'id'
       )
  ) then
    raise exception using errcode = '42501', message = 'Only Admin can remove a shipment with shipped yarn';
  end if;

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

create or replace function fleximp_private.capture_order_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $capture$
declare
  actor_id uuid := auth.uid();
  actor_address text;
  event_time timestamptz := clock_timestamp();
begin
  if actor_id is not null then
    select left(email, 320) into actor_address from auth.users where id = actor_id;
  end if;

  with prior_orders as (
    select value->>'id' as order_id, value as order_data
    from jsonb_array_elements(old.orders)
  ), new_orders as (
    select value->>'id' as order_id, value as order_data
    from jsonb_array_elements(new.orders)
  ), changed_orders as (
    select coalesce(p.order_id, n.order_id) as order_id, p.order_data as prior,
           n.order_data as latest,
           case when p.order_id is null then 'created'
                when n.order_id is null then 'deleted' else 'updated' end as event_type
    from prior_orders p full join new_orders n on p.order_id = n.order_id
    where p.order_data is distinct from n.order_data
  )
  insert into fleximp_private.order_audit
    (order_id, event_type, revision, occurred_at, actor_user_id, actor_email, order_ref, changes)
  select e.order_id, e.event_type, new.revision, event_time, actor_id,
         actor_address, left(coalesce(e.latest->>'ypo', e.prior->>'ypo'), 128), diffs.changes || splits.changes
  from changed_orders e
  cross join lateral (
    select coalesce(jsonb_object_agg(f.field_name, jsonb_build_object(
      'old', e.prior->f.field_name, 'new', e.latest->f.field_name
    )), '{}'::jsonb) as changes
    from unnest(array[
      'id','ypo','focus','supplier','origin','payment','mode','readyDate','etd','baseEta','eta','inHouse','exemption','delayDays','carrier','buyer','usd','status','paid','followUpOwner','nextAction'
    ]) as f(field_name)
    -- Only allow the existing flat scalar types and cap field values before
    -- writing, even if a project owner updates the table outside the RPC.
    where (e.prior->f.field_name) is distinct from (e.latest->f.field_name)
      and (e.prior->f.field_name is null or jsonb_typeof(e.prior->f.field_name) in
           ('string','number','null'))
      and (e.latest->f.field_name is null or jsonb_typeof(e.latest->f.field_name) in
           ('string','number','null'))
      and coalesce(length(e.prior->>f.field_name), 0) <= 1024
      and coalesce(length(e.latest->>f.field_name), 0) <= 1024
  ) diffs
  cross join lateral (
    select coalesce(jsonb_object_agg(p.key, jsonb_build_object('old',p.old_value,'new',p.new_value)), '{}'::jsonb) as changes
    from (values
      ('shipmentAmounts', fleximp_private.split_audit_value(e.prior->'split', false), fleximp_private.split_audit_value(e.latest->'split', false)),
      ('shipmentDates', fleximp_private.split_audit_value(e.prior->'split', true), fleximp_private.split_audit_value(e.latest->'split', true))
    ) p(key,old_value,new_value)
    where (p.key <> 'shipmentDates' and p.old_value is distinct from p.new_value)
       or (p.key = 'shipmentDates' and fleximp_private.split_audit_value(e.prior->'split', true, true)
           is distinct from fleximp_private.split_audit_value(e.latest->'split', true, true))
  ) splits
  where length(btrim(e.order_id)) between 1 and 128 and length(e.order_id) <= 1024
    and (e.event_type <> 'updated' or (diffs.changes || splits.changes) <> '{}'::jsonb);

  return null;
end;
$capture$;
revoke all on function fleximp_private.capture_order_audit() from public, anon, authenticated;

commit;
