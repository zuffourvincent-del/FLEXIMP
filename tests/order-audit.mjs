import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const {PGlite} = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
const A = '00000000-0000-4000-8000-000000000001';
const E = '00000000-0000-4000-8000-000000000002';
const V = '00000000-0000-4000-8000-000000000003';
const U = '00000000-0000-4000-8000-000000000004';
const sql = await readFile(process.argv[2] ||
  new URL('./fixtures/base.sql', import.meta.url), 'utf8');
const auditSql = await readFile(new URL('../supabase/migrations/202612140002_fleximp_audit.sql', import.meta.url), 'utf8');
const denied = (promise, code = '42501') => assert.rejects(promise, e => e.code === code);
const login = async id => {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id || '']);
  await db.exec(id ? 'set role authenticated' : 'set role anon');
};
const save = async (n, orders) =>
  (await db.query('select public.fleximp_save_orders($1,$2::jsonb) as r', [n, JSON.stringify(orders)])).rows[0].r;
const history = async id =>
  (await db.query('select public.fleximp_order_history($1) as r', [id])).rows[0].r;
const state = async () => (await db.query('select public.fleximp_get_state() as r')).rows[0].r;
const existing = {id:'existing', ypo:'Existing YPO', supplier:'Synthetic supplier', status:'Open', etd:'2026-12-01', paid:'No'};
const specialId = 'é'.repeat(128);
const order = {id:specialId, ypo:'FLEX-1', supplier:'Synthetic supplier'};
try {
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth; create table auth.users(id uuid primary key, email text unique);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
    insert into auth.users values ('${A}','admin@example.test'),('${E}','editor@example.test'),
      ('${V}','viewer@example.test'),('${U}','unassigned@example.test');
  `);
  await db.exec(sql);
  await db.exec(`insert into fleximp_private.members values ('${A}','admin'),('${E}','editor'),('${V}','viewer');`);
  await login(A);
  assert.equal((await save(0,[existing])).revision,1);
  await db.exec('reset role');
  await db.exec(auditSql);
  await login(A);
  assert.deepEqual(await history(existing.id), []);  // no backfill
  await denied(history('   '),'22023');
  await denied(history('x'.repeat(1025)),'22023');
  await login(null);
  await denied(history(existing.id));
  await login(U);
  await denied(history(existing.id));
  await login(V);
  assert.deepEqual(await history(existing.id), []);
  await denied(db.query('select * from fleximp_private.order_audit'));
  await denied(db.query('select fleximp_private.capture_order_audit()'));
  await denied(save(1,[existing,order]));
  await login(E);
  const updated = {...existing, status:'In transit', eta:'2026-12-06', exemption:'Customs', delayDays:5, paid:'Yes'};
  assert.equal((await save(1,[updated,order])).revision,2);
  const result = await history(existing.id);
  assert.equal(result.length,1);
  assert.equal(result[0].event_type,'updated');
  assert.equal(result[0].actor_email,'editor@example.test');
  assert.equal(result[0].order_id,existing.id);
  assert.ok(Date.parse(result[0].occurred_at) > 0);
  assert.deepEqual(result[0].changes,{
    delayDays:{old:null,new:5}, eta:{old:null,new:'2026-12-06'},
    exemption:{old:null,new:'Customs'}, paid:{old:'No',new:'Yes'},
    status:{old:'Open',new:'In transit'}
  });
  assert.equal((await history(order.id))[0].event_type,'created');
  assert.deepEqual((await history(order.id))[0].changes,{});
  assert.deepEqual(await history('nonexistent'),[]);
  await denied(save(1,[existing,order]),'40001');
  await denied(save(2,[updated]),'42501');
  await denied(save(2,[updated, {...order, badField:'x'}]),'22023');
  await db.exec('begin');
  await save(2,[{...updated,paid:'No'},order]);
  assert.equal((await history(existing.id)).length,2);
  await db.exec('rollback');
  assert.equal((await state()).revision,2);
  assert.equal((await history(existing.id)).length,1);
  let rev=3;
  await save(2,[order,{...updated, supplier:'Changed untracked field'}]);  // no per-order watched field change
  assert.equal((await history(existing.id)).length,1);
  await login(V);
  assert.equal((await history(existing.id))[0].actor_email,'editor@example.test');
  await login(A);
  const old = {...updated,supplier:'Changed untracked field'};
  for (let i=0;i<104;i++) {
    await save(rev++,[order,{...old,paid:(i%2===0?'No':'Yes')}]);
  }
  assert.equal((await history(existing.id)).length,100);
  await save(rev++,[old]);
  assert.equal((await history(order.id))[0].event_type,'deleted');
  await login(E);
  assert.deepEqual(await history(order.id), []);
  await login(V);
  assert.deepEqual(await history(order.id), []);
  await db.exec('reset role');
  await db.exec(auditSql);
  await login(A);
  assert.equal((await state()).revision,rev);
  assert.equal((await history(order.id)).length,2);
  console.log('PASS: baseline upgrade, migration rerun, valid save audit, attribution, explicit old/new values, no backfill, no replay on rejected/stale/rolled-back saves, nonempty changes, hidden deleted orders for non-admins, private table denial, 100-event limit and multibyte IDs.');
} finally {
  await db.close();
}
