begin;
-- Additive: no existing orders, auth users, or order permissions are rewritten.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('ydt-order-documents','ydt-order-documents',false,10485760,
 array['application/pdf','image/jpeg','image/png','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do nothing;
do $$ begin
 if not exists(select 1 from storage.buckets where id='ydt-order-documents' and public=false and file_size_limit=10485760) then
   raise exception 'Unexpected existing document bucket configuration';
 end if;
end $$;

create table fleximp_private.documents (
 id uuid primary key default gen_random_uuid(),
 document_group uuid not null,
 version integer not null check(version>0),
 order_id text not null check(length(order_id) between 1 and 128),
 order_ref text not null,
 supplier text not null,
 shipment_id text,
 shipment_ref text,
 category text not null check(category in ('Purchase order','Proforma invoice','Commercial invoice','Packing list','Letter of credit','BL / AWB','Customs','Delivery','Other')),
 reference text not null default '' check(length(reference)<=160),
 filename text not null check(length(filename) between 1 and 200),
 mime text not null check(mime in ('application/pdf','image/jpeg','image/png','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
 size_bytes bigint not null check(size_bytes between 1 and 10485760),
 object_path text generated always as (id::text) stored unique,
 created_by uuid not null,
 created_email text not null,
 created_at timestamptz not null default now(),
 status text not null default 'pending' check(status in ('pending','active','archived','cancelled')),
 uploaded_at timestamptz,
 archived_at timestamptz,
 archived_by uuid,
 archived_email text,
 -- reserved for future permission-filtered, server-side text indexing
 extracted_text text,
 unique(document_group,version)
);
alter table fleximp_private.documents enable row level security;
revoke all on fleximp_private.documents from public,anon,authenticated;
create index ydt_docs_order_status on fleximp_private.documents(order_id,status);
create index ydt_docs_uploaded on fleximp_private.documents(uploaded_at desc,id);

create function fleximp_private.doc_role()
returns text language sql stable security definer set search_path='' as $$
 select role from fleximp_private.members where user_id=auth.uid()
$$;
revoke all on function fleximp_private.doc_role() from public,anon,authenticated;
create function fleximp_private.doc_order(p_id text)
returns jsonb language sql stable security definer set search_path='' as $$
 select o.value from fleximp_private.state s cross join lateral jsonb_array_elements(s.orders) o(value)
 where s.id=1 and o.value->>'id'=p_id limit 1
$$;
revoke all on function fleximp_private.doc_order(text) from public,anon,authenticated;

-- Membership is checked for every object operation, not only in the browser.
-- Object names are random immutable document IDs, not user-supplied paths.
create function public.ydt_doc_object_allowed(p_name text,p_action text)
returns boolean language sql stable security definer set search_path='' as $$
 select exists (
 select 1 from fleximp_private.documents d
 cross join lateral (select fleximp_private.doc_role() as role) m
 where d.object_path=p_name and (
   (p_action='read' and m.role in ('admin','editor','viewer') and d.status='active'
       and (m.role='admin' or fleximp_private.doc_order(d.order_id) is not null))
   or (p_action='read' and m.role='admin' and d.status='archived' and d.uploaded_at is not null)
   or (p_action in ('upload','cancel') and m.role in ('admin','editor') and d.status='pending'
       and d.created_by=auth.uid() and (p_action='cancel' or (d.created_at>now()-interval '1 hour' and fleximp_private.doc_order(d.order_id) is not null)))
 ))
$$;
revoke all on function public.ydt_doc_object_allowed(text,text) from public,anon,authenticated;
grant execute on function public.ydt_doc_object_allowed(text,text) to authenticated;
create policy ydt_documents_select on storage.objects for select to authenticated using
 (bucket_id='ydt-order-documents' and public.ydt_doc_object_allowed(name,'read'));
create policy ydt_documents_insert on storage.objects for insert to authenticated with check
 (bucket_id='ydt-order-documents' and public.ydt_doc_object_allowed(name,'upload'));
-- No UPDATE/DELETE policy: even editors and admins cannot overwrite or physically
-- delete files in this app. Archive retains evidence. Failed uploads stay private.
-- Restrictive policies ensure other broad policies cannot expose this bucket.
create policy ydt_documents_select_guard on storage.objects as restrictive for select to authenticated using
 (bucket_id<>'ydt-order-documents' or (auth.uid() is not null and public.ydt_doc_object_allowed(name,'read')));
create policy ydt_documents_insert_guard on storage.objects as restrictive for insert to authenticated with check
 (bucket_id<>'ydt-order-documents' or (auth.uid() is not null and public.ydt_doc_object_allowed(name,'upload')));
create policy ydt_documents_anon_select_guard on storage.objects as restrictive for select to anon using (bucket_id<>'ydt-order-documents');
create policy ydt_documents_anon_insert_guard on storage.objects as restrictive for insert to anon with check (bucket_id<>'ydt-order-documents');
create policy ydt_documents_update_guard on storage.objects as restrictive for update to authenticated,anon using
 (bucket_id<>'ydt-order-documents') with check (bucket_id<>'ydt-order-documents');
create policy ydt_documents_delete_guard on storage.objects as restrictive for delete to authenticated,anon using
 (bucket_id<>'ydt-order-documents');

create function public.ydt_doc_begin(p_order text,p_shipment text,p_category text,p_reference text,p_filename text,p_mime text,p_size bigint,p_previous uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o jsonb; s jsonb; d fleximp_private.documents%rowtype; prev fleximp_private.documents%rowtype;
 g uuid:=gen_random_uuid(); v integer:=1; email text;
begin
 if coalesce(fleximp_private.doc_role(),'') not in ('admin','editor') then raise exception using errcode='42501',message='Document upload not permitted'; end if;
 -- Serialize reservations to prevent duplicate version numbers and bound pending usage.
 perform pg_advisory_xact_lock(724219,1);
 o:=fleximp_private.doc_order(p_order);
 if o is null then raise exception 'Order no longer exists'; end if;
 if p_previous is not null then
   select * into prev from fleximp_private.documents where id=p_previous and order_id=p_order and status='active';
   if not found then raise exception 'Prior document unavailable'; end if;
   g:=prev.document_group;
   select coalesce(max(version),0)+1 into v from fleximp_private.documents where document_group=g;
   p_category:=prev.category; p_shipment:=prev.shipment_id;
 end if;
 if nullif(p_shipment,'') is not null then
   select value into s from jsonb_array_elements(coalesce(o->'split'->'legs','[]'::jsonb)) where value->>'id'=p_shipment;
   if s is null then raise exception 'Shipment no longer exists'; end if;
 end if;
 if (select count(*) from fleximp_private.documents where created_by=auth.uid() and status='pending' and created_at>now()-interval '1 hour')>=10 then
   raise exception 'Too many unfinished uploads; finish them or wait one hour';
 end if;
 if nullif(btrim(p_filename),'') is null or length(p_filename)>200 or p_filename ~ '[[:cntrl:]/\\]' then raise exception 'Invalid filename'; end if;
 select u.email into email from auth.users u where u.id=auth.uid();
 insert into fleximp_private.documents(document_group,version,order_id,order_ref,supplier,shipment_id,shipment_ref,category,reference,filename,mime,size_bytes,created_by,created_email)
 values(g,v,p_order,o->>'ypo',o->>'supplier',nullif(p_shipment,''),s->>'ref',p_category,coalesce(btrim(p_reference),''),p_filename,p_mime,p_size,auth.uid(),email)
 returning * into d;
 return jsonb_build_object('id',d.id,'path',d.object_path);
end $$;

create function public.ydt_doc_finish(p_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare d fleximp_private.documents%rowtype; m jsonb;
begin
 if coalesce(fleximp_private.doc_role(),'') not in ('admin','editor') then raise exception using errcode='42501',message='Document upload not permitted'; end if;
 select * into d from fleximp_private.documents where id=p_id and created_by=auth.uid() for update;
 if not found or d.status not in ('pending','active') then raise exception 'Upload unavailable'; end if;
 if d.status='active' then return jsonb_build_object('id',d.id); end if;
 if fleximp_private.doc_order(d.order_id) is null then raise exception 'Order no longer exists'; end if;
 select metadata into m from storage.objects where bucket_id='ydt-order-documents' and name=d.object_path;
 if m is null or coalesce(m->>'size','') !~ '^[0-9]+$' or (m->>'size')::bigint<>d.size_bytes or coalesce(m->>'mimetype','')<>d.mime then raise exception 'File missing or file metadata does not match'; end if;
 update fleximp_private.documents set status='active',uploaded_at=now() where id=d.id;
 return jsonb_build_object('id',d.id);
end $$;

create function public.ydt_doc_cancel(p_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if coalesce(fleximp_private.doc_role(),'') not in ('admin','editor') then raise exception using errcode='42501',message='Not permitted'; end if;
 update fleximp_private.documents d set status='cancelled'
 where d.id=p_id and d.created_by=auth.uid() and d.status='pending'
 and not exists(select 1 from storage.objects where bucket_id='ydt-order-documents' and name=d.object_path);
 return found;
end $$;

create function public.ydt_doc_archive(p_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare email text;
begin
 if fleximp_private.doc_role() is distinct from 'admin' then raise exception using errcode='42501',message='Only Admin can archive documents'; end if;
 select u.email into email from auth.users u where u.id=auth.uid();
 update fleximp_private.documents set status='archived',archived_by=auth.uid(),archived_email=email,archived_at=now() where id=p_id and status='active';
 return found;
end $$;

create function public.ydt_doc_list(p_order text default null,p_query text default '',p_category text default '',p_archive boolean default false,p_offset integer default 0)
returns jsonb language plpgsql security definer stable set search_path='' as $$
declare r text:=fleximp_private.doc_role(); q text:=lower(btrim(coalesce(p_query,''))); result jsonb;
begin
 if coalesce(r,'') not in ('admin','editor','viewer') then raise exception using errcode='42501',message='No YDT membership'; end if;
 if length(q)>160 or p_offset is null or p_offset<0 or p_offset>100000 then raise exception 'Invalid search'; end if;
 with matched as (
 select d.id,d.document_group,d.version,d.order_id,coalesce(o.val->>'ypo',d.order_ref) as order_ref,
 coalesce(o.val->>'supplier',d.supplier) as supplier,d.shipment_id,d.shipment_ref,d.category,d.reference,d.filename,d.mime,d.size_bytes,d.object_path,
 d.created_email,d.created_at,d.uploaded_at,d.status,d.archived_at,d.archived_email
 from fleximp_private.documents d
 cross join lateral (select fleximp_private.doc_order(d.order_id) val) o
 where (p_order is null or d.order_id=p_order)
 and (d.status='active' or (d.status='pending' and d.created_by=auth.uid() and r in ('admin','editor'))
      or (p_archive and r='admin' and d.status='archived'))
 and (o.val is not null or (r='admin' and d.status<>'pending'))
 and (coalesce(p_category,'')='' or d.category=p_category)
 and (q='' or strpos(lower(concat_ws(' ',d.order_ref,d.supplier,o.val->>'ypo',o.val->>'supplier',d.filename,d.category,d.reference,d.shipment_ref,d.created_email,d.uploaded_at::date::text,d.created_at::date::text)),q)>0)
 order by d.created_at desc,d.id desc offset p_offset limit 101
 )
 select coalesce(jsonb_agg(to_jsonb(m)),'[]'::jsonb) into result from matched m;
 return result;
end $$;

create function public.ydt_doc_counts()
returns jsonb language plpgsql security definer stable set search_path='' as $$
declare r text:=fleximp_private.doc_role(); result jsonb;
begin
 if coalesce(r,'') not in ('admin','editor','viewer') then raise exception using errcode='42501',message='No YDT membership'; end if;
 select coalesce(jsonb_object_agg(order_id,n),'{}'::jsonb) into result from
 (select d.order_id,count(*) n from fleximp_private.documents d where d.status='active' and fleximp_private.doc_order(d.order_id) is not null group by d.order_id) counts;
 return result;
end $$;
revoke all on function public.ydt_doc_begin(text,text,text,text,text,text,bigint,uuid),public.ydt_doc_finish(uuid),public.ydt_doc_cancel(uuid),public.ydt_doc_archive(uuid),public.ydt_doc_list(text,text,text,boolean,integer),public.ydt_doc_counts() from public,anon,authenticated;
grant execute on function public.ydt_doc_begin(text,text,text,text,text,text,bigint,uuid),public.ydt_doc_finish(uuid),public.ydt_doc_cancel(uuid),public.ydt_doc_archive(uuid),public.ydt_doc_list(text,text,text,boolean,integer),public.ydt_doc_counts() to authenticated;
create function public.ydt_doc_checklist(p_order text)
returns jsonb language plpgsql security definer stable set search_path='' as $$
declare r text:=fleximp_private.doc_role(); result jsonb;
begin
 if coalesce(r,'') not in ('admin','editor','viewer') or fleximp_private.doc_order(p_order) is null then raise exception using errcode='42501',message='Order access required'; end if;
 select coalesce(jsonb_object_agg(category,n),'{}'::jsonb) into result from
 (select category,count(*) n from fleximp_private.documents where order_id=p_order and status='active' group by category) counts;
 return result;
end $$;
revoke all on function public.ydt_doc_checklist(text) from public,anon,authenticated;
grant execute on function public.ydt_doc_checklist(text) to authenticated;
commit;
