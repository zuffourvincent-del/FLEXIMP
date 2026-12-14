import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const {PGlite} = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const AD='00000000-0000-4000-8000-000000000001';
const ED='00000000-0000-4000-8000-000000000002';
const U1='00000000-0000-4000-8000-000000000003';
const U2='00000000-0000-4000-8000-000000000004';
const X1='00000000-0000-4000-8000-000000000010';
const X2='00000000-0000-4000-8000-000000000020';
const db=new PGlite();
const base=await readFile(process.argv[2] || new URL('./fixtures/base.sql',import.meta.url),'utf8');
const sql=await readFile(new URL('../supabase/migrations/202612140003_fleximp_invites.sql',import.meta.url),'utf8');
const denied=p=>assert.rejects(p,e=>e.code==='42501');
const as=async role=>{await db.exec('reset role'); if(role) await db.exec('set role '+role);};
const query=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.r;
const start=(email,role='viewer',attempt=X1,actor=AD)=>query('select public.fleximp_invites_begin($1,$2,$3,$4) r',[actor,email,role,attempt]);
const finish=(email,uid=null,definite=false,attempt=X1,actor=AD)=>query('select public.fleximp_invites_finish($1,$2,$3,$4,$5) r',[actor,email,attempt,uid,definite]);
const list=(actor=AD)=>query('select public.fleximp_invites_list($1) r',[actor]);
const row=id=>query('select role r from fleximp_private.members where user_id=$1',[id]);
const add=(id,email,invitedAt='now()')=>db.query('insert into auth.users(id,email,invited_at) values ($1,$2,'+invitedAt+')',[id,email]);
const p='one@flexknit.com', q='two@accord-knits.com', bad='wrong@flexknit.com', wrong='unknown@flexknit.com', race='race@flexknit.com';
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (
      id uuid primary key, email text unique, invited_at timestamptz,
      email_confirmed_at timestamptz, is_anonymous boolean not null default false
    );
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
  `);
  await add(AD,'owner@flexknit.com','null'); await add(ED,'editor@flexknit.com','null');
  await db.exec(base);
  await db.exec(sql); await db.exec(sql);
  await db.query("insert into fleximp_private.members values ($1,'admin'),($2,'editor')",[AD,ED]);
  for(const role of ['anon','authenticated']){
    await as(role); await denied(start(p)); await denied(finish(p)); await denied(list());
    await denied(db.query('select * from fleximp_private.invitations'));
  }
  await as('service_role');
  await denied(db.query('select * from fleximp_private.invitations'));
  await denied(start(p,'editor',X1,ED)); await denied(list(ED));
  assert.equal(await start('editor@flexknit.com'),'already_registered');
  assert.equal(await start('outside@sub.flexknit.com'),'invalid_email');
  assert.equal(await start('bad@accord--knits.com'),'invalid_email');
  assert.equal(await start('bad+@accord-knits.com','admin'),'invalid_role');
  assert.equal(await start(p,'editor'),'reserved');
  assert.equal(await start(p,'viewer',X2),'invite_locked');
  assert.equal((await list())[0].status,'sending');
  assert.equal((await finish(p,U1,false,X2)).code,'invite_locked');
  await as(); await add(U1,p);
  await as('service_role');
  assert.equal((await finish(p,U1)).invitation.role,'editor');
  assert.equal((await list())[0].status,'pending');
  assert.equal(await start(p),'invite_locked');
  await as(); assert.equal(await row(U1),'editor');
  await db.query('update auth.users set email_confirmed_at=now() where id=$1',[U1]);
  await as('service_role'); assert.equal((await list())[0].status,'accepted');
  await as(); await db.query('delete from fleximp_private.members where user_id=$1',[U1]);
  await as('service_role'); assert.equal((await list())[0].status,'needs_attention');
  assert.equal(await start(q),'reserved');
  assert.equal((await finish(q,null,true)).code,'delivery_unavailable');
  assert.equal(await start(q,'viewer',X2),'reserved');
  assert.equal((await finish(q)).code,'invite_locked'); // stale attempt cannot unset the new reservation
  assert.equal((await finish(q,null,false,X2)).code,'delivery_unavailable');
  assert.equal(await start(q),'invite_locked'); // uncertain sender is blocked from duplicates
  assert.equal(await start(wrong),'reserved');
  assert.equal((await finish(wrong,AD)).code,'invite_locked');
  assert.equal(await start(bad),'reserved');
  await as(); await add(U2,bad);
  await as('service_role');
  assert.equal((await finish(bad,null,true)).code,'delivery_unavailable');
  assert.equal(await start(bad),'invite_locked'); // known mail failure but account exists: no resend
  assert.equal(await start(race),'reserved');
  await as(); await db.query("update fleximp_private.members set role='editor' where user_id=$1",[AD]);
  await as('service_role');
  assert.equal((await finish(race)).code,'not_admin');
  await denied(list());
  await as(); assert.equal(await row(U2),undefined);
  const orig=await db.query('select revision,orders from fleximp_private.state');
  assert.deepEqual(orig.rows,[{revision:0,orders:[]}]);
  console.log('PASS: migration rerun, isolated permissions, role assignment, confirmed acceptance, revocation, wrong identity rejection, safe retry, duplicate protection, Admin revocation race, unchanged orders.');
} finally {await db.close();}
