begin;

-- Enforce Flexknit’s approved work domains on future grants/role changes.
-- Do not rewrite existing memberships or prevent revocation.
create or replace function fleximp_private.require_confirmed_work_account()
returns trigger language plpgsql security definer set search_path = '' as $policy$
begin
  if tg_op = 'UPDATE' and new.user_id is not distinct from old.user_id
      and new.role is not distinct from old.role then return new; end if;
  if not exists (
    select 1 from auth.users u
    where u.id = new.user_id
      and u.email_confirmed_at is not null
      and u.is_anonymous is false
      and lower(u.email) ~ '^[a-z0-9][a-z0-9._-]{0,63}@(flexknit[.]com|accord-knits[.]com)$'
  ) then
    raise exception using errcode = '22023', message = 'Role changes require a confirmed Flexknit or Accord Knits work account';
  end if;
  return new;
end;
$policy$;
revoke all on function fleximp_private.require_confirmed_work_account() from public, anon, authenticated;

drop trigger if exists fleximp_require_confirmed_work_account on fleximp_private.members;
create trigger fleximp_require_confirmed_work_account
before insert or update of user_id, role on fleximp_private.members
for each row execute function fleximp_private.require_confirmed_work_account();

commit;
