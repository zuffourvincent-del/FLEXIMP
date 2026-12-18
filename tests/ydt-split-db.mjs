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
  for(const path of ['fixtures/base.sql','../supabase/migrations/202612140001_fleximp_follow_up.sql','../supabase/migrations/202612140002_fleximp_audit.sql','../supabase/migrations/202612180001_fleximp_ready_date.sql','../supabase/migrations/202612180002_fleximp_admin_activity.sql','../supabase/migrations/202612180004_fleximp_supplier_directory.sql',
    '../supabase/migrations/202612180005_fleximp_split_shipments.sql']){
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
  const air={id:'air-01',ref:'AWB-A',mode:'AIR',etd:'2026-12-18',eta:'2026-12-20',shippedGrams:300001,receivedGrams:300001};
  const sea={id:'sea-01',ref:'BL-S',mode:'SEA',etd:'2026-12-19',eta:'2027-01-13',shippedGrams:699999,receivedGrams:0};
  const split={orderedGrams:1000000,legs:[air,sea]};
  const order={...(await load()).orders[0],split};
  await use(editor);
  const saved=await save(2,[order]);
  assert.equal(saved.revision,3);
  assert.deepEqual(saved.orders[0].split,split);
  await assert.rejects(save(2,[order]),{code:'40001'});
  await assert.rejects(save(3,[{...order,split:{...split,legs:[air]}}]),{code:'42501'});
  for(const proposed of [
    { ...order,split:{...split,legs:[air,{...sea,receivedGrams:700000}]} },
    { ...order,split:{...split,legs:[air,{...sea,shippedGrams:700000}]} },
    { ...order,split:{...split,legs:[{...air,eta:'2026-02-29'},sea]} },
    { ...order,split:{...split,legs:[{...air,receivedGrams:1.2},sea]} },
    { ...order,split:{...split,legs:[air,{...sea,id:air.id}]} },
    { ...order,split:{...split,legs:null} },
    { ...order,split:null }
  ]) await assert.rejects(save(3,[proposed]),{code:'22023'});
  const {split: ignored,...fromOldTab}=order;
  const legacy=await save(3,[{...fromOldTab,focus:'legacy update'}]);
  assert.deepEqual(legacy.orders[0].split,split);
  await use(viewer);
  assert.deepEqual((await load()).orders[0].split,split);
  await assert.rejects(save(4,[order]),{code:'42501'});
  await use(admin);
  let entries=await audit();
  assert.match(entries[1].changes.shipmentAmounts.new,/AWB-A AIR: 300.001 kg shipped/);
  assert.match(entries[1].changes.shipmentDates.new,/BL-S: ETD 2026-12-19 \/ ETA 2027-01-13/);
  let renamed={...split,legs:[{...air,ref:'AWB-B'},sea]};
  await save(4,[{...order,split:renamed}]);
  assert.equal(Object.hasOwn((await audit())[0].changes,'shipmentDates'),false);
  let received={...renamed,legs:[renamed.legs[0],{...sea,receivedGrams:699999}]};
  await save(5,[{...order,split:received}]);
  assert.equal(Object.hasOwn((await audit())[0].changes,'shipmentDates'),false);
  await save(6,[{...order,split:{...received,legs:[received.legs[0],{...received.legs[1],eta:'2027-01-14'}]}}]);
  assert.match((await audit())[0].changes.shipmentDates.new,/2027-01-14/);
  await use(null); await assert.rejects(load(),{code:'42501'});
  console.log('PASS: split sync, precision, invalid quantity and date rejection, legacy save preservation, role checks, audit and real date changes.');
}finally{await db.close();}
