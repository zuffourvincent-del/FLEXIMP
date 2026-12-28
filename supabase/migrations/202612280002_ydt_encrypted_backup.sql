begin;
-- A bounded, read-only Admin snapshot. No credentials or authentication secrets.
create or replace function public.ydt_backup_manifest()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb; bytes bigint; n bigint;
begin
 if fleximp_private.doc_role() is distinct from 'admin' then
  raise exception using errcode='42501',message='Only YDT Admin can create a recovery backup';
 end if;
 select coalesce(sum(size_bytes),0),count(*) into bytes,n
 from fleximp_private.documents where status in ('active','archived');
 if bytes>67108864 or n>10000 or (select count(*) from fleximp_private.order_audit)>50000 then
  raise exception 'Workspace exceeds the browser backup limit; arrange a server-side backup.';
 end if;
 select jsonb_build_object('format','ydt-recovery','version',1,'created_at',now(),
   'revision',s.revision,'orders',s.orders,
   'suppliers',(select coalesce(jsonb_agg(to_jsonb(d) order by d.name_key),'[]'::jsonb) from fleximp_private.supplier_directory d),
   'audit',(select coalesce(jsonb_agg(to_jsonb(a) order by a.event_id),'[]'::jsonb) from fleximp_private.order_audit a),
   'documents',(select coalesce(jsonb_agg(to_jsonb(d) order by d.id),'[]'::jsonb) from fleximp_private.documents d where d.status in ('active','archived')),
   'pending_count',(select count(*) from fleximp_private.documents where status='pending'),
   'document_bytes',bytes) into result from fleximp_private.state s where s.id=1;
 if result is null or octet_length(result::text)>16777216 then
  raise exception 'Workspace metadata exceeds the browser backup limit; arrange a server-side backup.';
 end if;
 return result;
end $$;
revoke all on function public.ydt_backup_manifest() from public,anon,authenticated;
grant execute on function public.ydt_backup_manifest() to authenticated;
commit;
