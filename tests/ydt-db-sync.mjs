import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const db=new PGlite();
const admin='00000000-0000-4000-8000-000000000211';
const editor='00000000-0000-4000-8000-000000000212';
const viewer='00000000-0000-4000-8000-000000000213';
const use=async id=>{
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id||'']);
  await db.exec(id?'set role authenticated':'set role anon');
};
const query=async (sql,args=[]) => (await db.query(sql,args)).rows[0].value;
const load=()=>query('select public.fleximp_get_state() as value');
const save=(rev,orders)=>query('select public.fleximp_save_orders($1,$2::jsonb) as value',[rev,JSON.stringify(orders)]);
const audit=()=>query('select public.fleximp_admin_activity() as value');
try{
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key,email text unique,is_anonymous boolean not null default false);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    insert into auth.users(id,email) values ('${admin}','admin@example.test'),('${editor}','editor@example.test'),('${viewer}','viewer@example.test');`);
  for(const path of ['fixtures/base.sql','../supabase/migrations/202612140001_fleximp_follow_up.sql','../supabase/migrations/202612140002_fleximp_audit.sql','../supabase/migrations/202612180001_fleximp_ready_date.sql','../supabase/migrations/202612180002_fleximp_admin_activity.sql','../supabase/migrations/202612180004_fleximp_supplier_directory.sql']){
    await db.exec(await readFile(new URL(path,import.meta.url),'utf8'));
  }
  await db.exec(`insert into fleximp_private.members values ('${admin}','admin'),('${editor}','editor'),('${viewer}','viewer');
    insert into fleximp_private.supplier_directory values ('synthetic supplier','Synthetic Supplier');`);
  const row={id:'synthetic-1',ypo:'YPO-SYNC-TEST',supplier:'Synthetic Supplier',origin:'IT',status:'In Production',readyDate:'2027-01-06'};
  await use(editor);
  assert.equal((await save(0,[row])).revision,1);
  await use(admin);
  const before=await load();
  assert.deepEqual(before.orders,[row]);
  assert.deepEqual(before.supplier_names,['Synthetic Supplier']);
  await save(before.revision,[{...row,status:'In Transit'}]);
  const events=await audit();
  assert.deepEqual(events.map(v=>[v.event_type,v.actor_email]),[['updated','admin@example.test'],['created','editor@example.test']]);
  await use(editor);
  assert.equal((await load()).orders[0].status,'In Transit');
  await assert.rejects(save(1,[row]),{code:'40001'});
  await assert.rejects(save(2,[]),{code:'42501'});
  await assert.rejects(audit(),{code:'42501'});
  await use(viewer);
  assert.equal((await load()).orders[0].readyDate,'2027-01-06');
  await assert.rejects(save(2,[row]),{code:'42501'});
  await use(null); await assert.rejects(load(),{code:'42501'});
  console.log('PASS: isolated database sync between Admin and Editor, history, supplier, and access controls.');
}finally{await db.close();}
