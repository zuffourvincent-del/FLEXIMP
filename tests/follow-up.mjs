import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const {PGlite} = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
const user = '00000000-0000-4000-8000-000000000111';
const viewer = '00000000-0000-4000-8000-000000000112';
const original = {id:'one',ypo:'YPO-001',supplier:'Test Supplier',paid:'Pending',eta:'2026-12-20'};
const role = async id => {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id || '']);
  await db.exec(id ? 'set role authenticated' : 'set role anon');
};
const save = async (rev, rows) => (await db.query('select public.fleximp_save_orders($1,$2::jsonb) as s',[rev,JSON.stringify(rows)])).rows[0].s;
const state = async () => (await db.query('select public.fleximp_get_state() as s')).rows[0].s;
const file = path => readFile(new URL(path,import.meta.url),'utf8');
try {
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth; create table auth.users(id uuid primary key, email text unique);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
    insert into auth.users values ('${user}','editor@flexknit.com'),('${viewer}','viewer@flexknit.com');
  `);
  await db.exec(await file('./fixtures/base.sql'));
  await db.exec(`insert into fleximp_private.members values ('${user}','editor'),('${viewer}','viewer');`);
  await role(user);
  await save(0,[original]);
  await db.exec('reset role');
  await db.exec(await file('../supabase/migrations/202612140001_fleximp_follow_up.sql'));
  await db.exec(await file('../supabase/migrations/202612140002_fleximp_audit.sql'));
  await role(user);
  assert.deepEqual((await state()).orders,[original]);
  assert.equal((await state()).revision,1);
  const owner = {...original,followUpOwner:'Customs desk',nextAction:'Confirm arrival'};
  await save(1,[owner]);
  const oldClient = {...original,paid:'Paid'};
  assert.deepEqual((await save(2,[oldClient])).orders,[{...owner,paid:'Paid'}]);
  assert.equal((await save(3,[{...oldClient,nextAction:''}])).orders[0].nextAction,'');
  assert.equal((await state()).orders[0].followUpOwner,'Customs desk');
  await assert.rejects(save(4,[{...oldClient,followUpOwner:'x'.repeat(255)}]),{code:'22023'});
  await assert.rejects(save(4,[{...oldClient,nextAction:{junk:true}}]),{code:'22023'});
  await assert.rejects(save(3,[oldClient]),{code:'40001'});
  await assert.rejects(save(4,[]),{code:'42501'});
  await role(viewer);
  await assert.rejects(save(4,[owner]),{code:'42501'});
  const events = (await db.query("select public.fleximp_order_history('one') as a")).rows[0].a;
  assert.equal(events.length,3);
  assert.deepEqual(events[0].changes.nextAction,{old:'Confirm arrival',new:''});
  assert.deepEqual(events[1].changes,{paid:{old:'Pending',new:'Paid'}});
  assert.equal(events[2].actor_email,'editor@flexknit.com');
  await role(null);
  await assert.rejects(db.query("select public.fleximp_order_history('one')"),{code:'42501'});
  console.log('PASS: migration preserves data, older tabs preserve follow-up, explicit clears work, validation and role/conflict checks hold, audit is exact.');
} finally { await db.close(); }
