begin;
-- Current revisions are computed from immutable finalized records; never mutate
-- old status, bytes or links. An archived latest revision does not resurrect v1.
create index if not exists ydt_docs_finalized_group_version
 on fleximp_private.documents(document_group,version desc) where status in ('active','archived');
alter table fleximp_private.documents
 add column if not exists indexed_at timestamptz,
 add column if not exists indexed_by uuid;

create or replace view fleximp_private.doc_current as
 select d.* from fleximp_private.documents d
 where d.status='active' and not exists (
   select 1 from fleximp_private.documents n where n.document_group=d.document_group
   and n.version>d.version and n.status in ('active','archived')
 );
revoke all on fleximp_private.doc_current from public,anon,authenticated;

create or replace function public.ydt_doc_list(p_order text default null,p_query text default '',p_category text default '',p_archive boolean default false,p_offset integer default 0)
returns jsonb language plpgsql security definer stable set search_path='' as $$
declare r text:=fleximp_private.doc_role(); q text:=lower(btrim(regexp_replace(coalesce(p_query,''),'[[:space:]]+',' ','g'))); result jsonb;
begin
 if coalesce(r,'') not in ('admin','editor','viewer') then raise exception using errcode='42501',message='No YDT membership'; end if;
 if length(q)>160 or p_offset is null or p_offset<0 or p_offset>100000 then raise exception 'Invalid search'; end if;
 with matched as (
 select d.id,d.document_group,d.version,d.order_id,coalesce(o.val->>'ypo',d.order_ref) as order_ref,
 coalesce(o.val->>'supplier',d.supplier) as supplier,d.shipment_id,d.shipment_ref,
 leg.val->>'ref' as shipment_current_ref,
 (d.shipment_id is not null and leg.val is null) as shipment_needs_review,
 d.category,d.reference,d.filename,d.mime,d.size_bytes,d.object_path,
 d.created_email,d.created_at,d.uploaded_at,d.status,d.archived_at,d.archived_email,
 (c.id is not null) as is_current,(nullif(d.extracted_text,'') is not null) as has_search_text,
 d.indexed_at
 from fleximp_private.documents d
 left join fleximp_private.doc_current c on c.id=d.id
 cross join lateral (select fleximp_private.doc_order(d.order_id) val) o
 left join lateral (
   select value as val from jsonb_array_elements(case when jsonb_typeof(o.val->'split'->'legs')='array' then o.val->'split'->'legs' else '[]'::jsonb end)
   where value->>'id'=d.shipment_id limit 1
 ) leg on true
 where (p_order is null or d.order_id=p_order)
 and (c.id is not null or (d.status='pending' and d.created_by=auth.uid() and r in ('admin','editor'))
      or (p_archive and d.status='active') or (p_archive and r='admin' and d.status='archived'))
 and (o.val is not null or (r='admin' and d.status<>'pending'))
 and (coalesce(p_category,'')='' or d.category=p_category)
 and (q='' or strpos(lower(concat_ws(' ',d.order_ref,d.supplier,o.val->>'ypo',o.val->>'supplier',d.filename,d.category,d.reference,d.shipment_ref,leg.val->>'ref',d.created_email,d.uploaded_at::date::text,d.created_at::date::text)),q)>0
       or strpos(lower(coalesce(d.extracted_text,'')),q)>0)
 order by d.created_at desc,d.id desc offset p_offset limit 101
 )
 select coalesce(jsonb_agg(to_jsonb(m) order by m.created_at desc,m.id desc),'[]'::jsonb) into result from matched m;
 return result;
end $$;

create or replace function public.ydt_doc_counts()
returns jsonb language plpgsql security definer stable set search_path='' as $$
declare r text:=fleximp_private.doc_role(); result jsonb;
begin
 if coalesce(r,'') not in ('admin','editor','viewer') then raise exception using errcode='42501',message='No YDT membership'; end if;
 select coalesce(jsonb_object_agg(order_id,n),'{}'::jsonb) into result from
 (select d.order_id,count(*) n from fleximp_private.doc_current d where fleximp_private.doc_order(d.order_id) is not null group by d.order_id) counts;
 return result;
end $$;

create or replace function public.ydt_doc_checklist(p_order text)
returns jsonb language plpgsql security definer stable set search_path='' as $$
declare r text:=fleximp_private.doc_role(); o jsonb; legs jsonb; result jsonb;
begin
 o:=fleximp_private.doc_order(p_order);
 if coalesce(r,'') not in ('admin','editor','viewer') or o is null then raise exception using errcode='42501',message='Order access required'; end if;
 legs:=case when jsonb_typeof(o->'split'->'legs')='array' then o->'split'->'legs' else '[]'::jsonb end;
 select coalesce(jsonb_object_agg(category,n),'{}'::jsonb) into result from
 (select category,count(*) n from fleximp_private.doc_current where order_id=p_order and (coalesce(jsonb_typeof(o->'split')='object',false) or category<>'BL / AWB' or shipment_id is null) group by category) counts;
 return result || jsonb_build_object(
   'split_order',coalesce(jsonb_typeof(o->'split')='object',false),
   'shipment_checks',coalesce((
     select jsonb_agg(jsonb_build_object('id',l.val->>'id','ref',l.val->>'ref','mode',l.val->>'mode','count',
       (select count(*) from fleximp_private.doc_current d where d.order_id=p_order and d.category='BL / AWB' and d.shipment_id=l.val->>'id')) order by l.ord)
     from jsonb_array_elements(legs) with ordinality l(val,ord)
   ),'[]'::jsonb),
   'unlinked_transport',(select count(*) from fleximp_private.doc_current d where d.order_id=p_order and d.category='BL / AWB'
    and (d.shipment_id is null or not exists(select 1 from jsonb_array_elements(legs) l where l->>'id'=d.shipment_id)))
 );
end $$;

-- The search index is private user-provided text, not an automatically verified
-- transcription. No document contents are sent to an outside OCR service.
create or replace function public.ydt_doc_set_search_text(p_id uuid,p_text text)
returns boolean language plpgsql security definer set search_path='' as $$
declare t text;
begin
 if coalesce(fleximp_private.doc_role(),'') not in ('admin','editor') then raise exception using errcode='42501',message='Document indexing not permitted'; end if;
 if p_text is null or char_length(p_text)>80000 or octet_length(p_text)>320000 then raise exception 'Search text too large (max 80,000 characters)'; end if;
 t:=btrim(regexp_replace(p_text,'[[:space:]]+',' ','g'));
 update fleximp_private.documents d set extracted_text=nullif(t,''),indexed_at=now(),indexed_by=auth.uid()
 where d.id=p_id and d.status='active' and fleximp_private.doc_order(d.order_id) is not null
 and exists (select 1 from fleximp_private.doc_current c where c.id=d.id);
 return found;
end $$;
revoke all on function public.ydt_doc_list(text,text,text,boolean,integer),public.ydt_doc_counts(),public.ydt_doc_checklist(text),public.ydt_doc_set_search_text(uuid,text) from public,anon,authenticated;
grant execute on function public.ydt_doc_list(text,text,text,boolean,integer),public.ydt_doc_counts(),public.ydt_doc_checklist(text),public.ydt_doc_set_search_text(uuid,text) to authenticated;
-- Compact per-order summary for the dashboard. Missing means not filed,
-- not that a transport document is already due or clearance has been refused.
create or replace function public.ydt_doc_transport_checks()
returns jsonb language plpgsql security definer stable set search_path='' as $$
declare r text:=fleximp_private.doc_role(); result jsonb;
begin
 if coalesce(r,'') not in ('admin','editor','viewer') then raise exception using errcode='42501',message='No YDT membership'; end if;
 with orders as (
   select o.value as val,o.value->>'id' as id,
     coalesce(jsonb_typeof(o.value->'split')='object',false) as split_order,
     case when jsonb_typeof(o.value->'split'->'legs')='array' then o.value->'split'->'legs' else '[]'::jsonb end as legs
   from fleximp_private.state s cross join lateral jsonb_array_elements(s.orders) o(value)
   where s.id=1 and nullif(o.value->>'id','') is not null
 ), transport as (
   select order_id,shipment_id,count(*) as n from fleximp_private.doc_current
    where category='BL / AWB' group by order_id,shipment_id
 ), stats as (
   select o.id,o.split_order,
    jsonb_array_length(o.legs) as scheduled,
    (select count(*) from jsonb_array_elements(o.legs) l where not exists
      (select 1 from transport d where d.order_id=o.id and d.shipment_id=l->>'id')) as missing,
    coalesce((select sum(d.n) from transport d where d.order_id=o.id and
      (d.shipment_id is null or not exists(select 1 from jsonb_array_elements(o.legs) l where l->>'id'=d.shipment_id))),0) as unlinked,
    not exists(select 1 from transport d where d.order_id=o.id and d.shipment_id is null) as no_order_document
   from orders o
 )
 select coalesce(jsonb_object_agg(id,jsonb_build_object(
   'missingTransport',case when split_order then missing>0 else no_order_document end,
   'missingLegs',missing,'scheduledLegs',scheduled,'unlinkedTransport',case when split_order then unlinked else 0 end
 )),'{}'::jsonb) into result from stats;
 return result;
end $$;
revoke all on function public.ydt_doc_transport_checks() from public,anon,authenticated;
grant execute on function public.ydt_doc_transport_checks() to authenticated;
create or replace function public.ydt_doc_begin(p_order text,p_shipment text,p_category text,p_reference text,p_filename text,p_mime text,p_size bigint,p_previous uuid default null)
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
   select * into prev from fleximp_private.doc_current where id=p_previous and order_id=p_order;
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


commit;
