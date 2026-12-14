-- Run as the project owner after 001_fleximp.sql. This creates no backfilled events.
begin;

create table if not exists fleximp_private.order_audit (
  event_id bigint generated always as identity primary key,
  order_id text not null check (length(btrim(order_id)) between 1 and 128
                                and length(order_id) <= 1024),
  event_type text not null check (event_type in ('created','updated','deleted')),
  revision integer not null check (revision >= 0),
  occurred_at timestamptz not null,
  actor_user_id uuid,
  actor_email text check (length(actor_email) <= 320),
  changes jsonb not null check (jsonb_typeof(changes) = 'object')
);

-- The hash keeps index entries small even for multibyte legacy IDs.
-- Retrieval still checks the full ID for exact equality.
create index if not exists order_audit_id_recent
  on fleximp_private.order_audit (md5(order_id), event_id desc);
alter table fleximp_private.order_audit enable row level security;
revoke all on table fleximp_private.order_audit from public, anon, authenticated;
revoke all on sequence fleximp_private.order_audit_event_id_seq from public, anon, authenticated;

-- Normal order changes go through the existing guarded save RPC. The audit
-- insert is in the same transaction, so rejected or rolled back saves never log.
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
    (order_id, event_type, revision, occurred_at, actor_user_id, actor_email, changes)
  select e.order_id, e.event_type, new.revision, event_time, actor_id,
         actor_address, diffs.changes
  from changed_orders e
  cross join lateral (
    select coalesce(jsonb_object_agg(f.field_name, jsonb_build_object(
      'old', e.prior->f.field_name, 'new', e.latest->f.field_name
    )), '{}'::jsonb) as changes
    from unnest(array[
      'etd','baseEta','eta','inHouse','exemption','delayDays','status','paid',
      'followUpOwner','nextAction'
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
  where length(btrim(e.order_id)) between 1 and 128 and length(e.order_id) <= 1024
    and (e.event_type <> 'updated' or diffs.changes <> '{}'::jsonb);

  return null;
end;
$capture$;
revoke all on function fleximp_private.capture_order_audit() from public, anon, authenticated;

drop trigger if exists fleximp_order_audit on fleximp_private.state;
create trigger fleximp_order_audit
after update of orders on fleximp_private.state
for each row when (old.orders is distinct from new.orders)
execute function fleximp_private.capture_order_audit();

create or replace function public.fleximp_order_history(p_order_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $history$
declare
  member_role text;
  result jsonb;
begin
  select role into member_role from fleximp_private.members
    where user_id = auth.uid() for share;
  if member_role is null or member_role not in ('admin','editor','viewer') then
    raise exception using errcode = '42501', message = 'No FLEXIMP membership';
  end if;
  if p_order_id is null or length(p_order_id) > 1024
      or length(btrim(p_order_id)) not between 1 and 128 then
    raise exception using errcode = '22023', message = 'Invalid order ID';
  end if;
  -- Non-admins may inspect history only for a currently visible order.
  select coalesce(jsonb_agg(jsonb_build_object(
      'order_id', q.order_id, 'event_type', q.event_type,
      'occurred_at', q.occurred_at, 'actor_email', q.actor_email, 'changes', q.changes
    ) order by q.event_id desc), '[]'::jsonb) into result
  from (
    select event_id, order_id, event_type, occurred_at, actor_email, changes
    from fleximp_private.order_audit
    where md5(order_id) = md5(p_order_id) and order_id = p_order_id
      and (member_role = 'admin' or exists (
        select 1 from fleximp_private.state as s
        cross join lateral jsonb_array_elements(s.orders) as item(value)
        where s.id = 1 and item.value->>'id' = p_order_id
      ))
    order by event_id desc limit 100
  ) q;
  return result;
end;
$history$;

revoke all on function public.fleximp_order_history(text) from public, anon, authenticated;
grant execute on function public.fleximp_order_history(text) to authenticated;

commit;
