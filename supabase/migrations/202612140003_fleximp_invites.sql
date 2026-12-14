-- Additive migration. Requires 001_fleximp.sql. No account, order, or settings changes.
begin;

create table if not exists fleximp_private.invitations (
  email text primary key check (
    char_length(email) <= 128
    and email = lower(email)
    and email ~ '^[a-z0-9_%+-]+([.][a-z0-9_%+-]+)*@(flexknit[.]com|accord-knits[.]com)$'
  ),
  role text not null check (role in ('viewer', 'editor')),
  state text not null check (state in ('sending','sent','failed','needs_attention')),
  attempt uuid not null,
  started_at timestamptz not null,
  sent_at timestamptz,
  inviter uuid references auth.users(id) on delete set null,
  recipient uuid references auth.users(id) on delete set null
);
alter table fleximp_private.invitations enable row level security;
revoke all on fleximp_private.invitations from public, anon, authenticated, service_role;

create or replace function public.fleximp_invites_list(p_actor uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from fleximp_private.members where user_id = p_actor and role = 'admin') then
    raise exception using errcode = '42501', message = 'Only an Admin can manage invitations';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('email', q.email, 'role', q.role,
      'status', q.status, 'invited_at', q.sent_at) order by q.started_at desc, q.email)
    from (
      select i.email, coalesce(m.role, i.role) as role, i.started_at, i.sent_at,
        case
          when i.state = 'sent' and (u.id is null or lower(u.email) is distinct from i.email or m.user_id is null) then 'needs_attention'
          when i.state = 'sent' and u.email_confirmed_at is not null then 'accepted'
          when i.state = 'sent' then 'pending'
          when i.state = 'sending' and i.started_at > now() - interval '2 minutes' then 'sending'
          else 'needs_attention'
        end as status
      from fleximp_private.invitations i
      left join auth.users u on u.id = i.recipient
      left join fleximp_private.members m on m.user_id = i.recipient
      order by i.started_at desc, i.email
      limit 250
    ) q
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fleximp_invites_begin(p_actor uuid, p_email text, p_role text, p_attempt uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare existing_state text;
begin
  -- Same lock as the direct membership RPC. Begin and finish both recheck the Admin role.
  perform pg_advisory_xact_lock(457813, 1);
  if not exists (select 1 from fleximp_private.members where user_id = p_actor and role = 'admin') then
    raise exception using errcode = '42501', message = 'Only an Admin can manage invitations';
  end if;
  if p_email is null or char_length(p_email) > 128 or p_email <> lower(p_email)
     or p_email !~ '^[a-z0-9_%+-]+([.][a-z0-9_%+-]+)*@(flexknit[.]com|accord-knits[.]com)$' then
    return 'invalid_email';
  end if;
  if p_role is null or p_role not in ('editor','viewer') or p_attempt is null then
    return 'invalid_role';
  end if;

  select state into existing_state from fleximp_private.invitations where email = p_email;
  if existing_state is not null and existing_state <> 'failed' then return 'invite_locked'; end if;
  if exists (select 1 from auth.users where lower(email) = p_email) then return 'already_registered'; end if;
  if (select count(*) from fleximp_private.invitations where started_at >= now() - interval '1 hour') >= 30 then
    return 'rate_limited';
  end if;
  insert into fleximp_private.invitations(email, role, state, attempt, started_at, inviter)
    values (p_email, p_role, 'sending', p_attempt, clock_timestamp(), p_actor)
    on conflict (email) do update set role = excluded.role, state = 'sending',
      attempt = excluded.attempt, started_at = excluded.started_at, inviter = excluded.inviter,
      sent_at = null, recipient = null;
  return 'reserved';
end;
$$;

create or replace function public.fleximp_invites_finish(
  p_actor uuid, p_email text, p_attempt uuid, p_recipient uuid, p_definite_failure boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare job fleximp_private.invitations%rowtype; existing_role text; is_confirmed boolean;
begin
  perform pg_advisory_xact_lock(457813, 1);
  select * into job from fleximp_private.invitations i where i.email = p_email for update;
  if job.attempt is distinct from p_attempt or job.inviter is distinct from p_actor
      or job.state is distinct from 'sending' then
    return jsonb_build_object('code', 'invite_locked');
  end if;
  if not exists (select 1 from fleximp_private.members where user_id = p_actor and role = 'admin') then
    update fleximp_private.invitations set state = 'needs_attention' where email = p_email;
    return jsonb_build_object('code', 'not_admin');
  end if;
  if p_recipient is null then
    update fleximp_private.invitations set state = case
      when p_definite_failure and not exists (select 1 from auth.users where lower(email) = p_email)
        then 'failed'
      else 'needs_attention'
    end where email = p_email;
    return jsonb_build_object('code', 'delivery_unavailable');
  end if;
  -- Require the exact identity returned by the trusted Auth invite, with a matching,
  -- freshly invited non-anonymous account. Never assign based on email alone.
  select u.email_confirmed_at is not null into is_confirmed from auth.users u
    where u.id = p_recipient and lower(u.email) = job.email
      and not u.is_anonymous and u.invited_at >= job.started_at - interval '5 seconds';
  if not found then
    update fleximp_private.invitations set state = 'needs_attention' where email = p_email;
    return jsonb_build_object('code', 'invite_locked');
  end if;
  insert into fleximp_private.members(user_id, role) values (p_recipient, job.role)
    on conflict (user_id) do nothing;
  select role into existing_role from fleximp_private.members where user_id = p_recipient;
  update fleximp_private.invitations
    set state = 'sent', recipient = p_recipient, sent_at = clock_timestamp()
    where email = p_email returning * into job;
  return jsonb_build_object('invitation', jsonb_build_object(
    'email', job.email, 'role', existing_role, 'status', case when is_confirmed then 'accepted' else 'pending' end,
    'invited_at', job.sent_at));
end;
$$;

revoke all on function public.fleximp_invites_list(uuid),
  public.fleximp_invites_begin(uuid,text,text,uuid),
  public.fleximp_invites_finish(uuid,text,uuid,uuid,boolean) from public, anon, authenticated, service_role;
grant execute on function public.fleximp_invites_list(uuid),
  public.fleximp_invites_begin(uuid,text,text,uuid),
  public.fleximp_invites_finish(uuid,text,uuid,uuid,boolean) to service_role;
commit;
