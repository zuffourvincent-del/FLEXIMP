import assert from 'node:assert/strict';
import { createInviteHandler } from '../supabase/functions/fleximp-invite/handler.ts';

const A='11111111-1111-4111-8111-111111111111', T='22222222-2222-4222-8222-222222222222';
const origin='https://pilot.example.test';
const calls = [];
const dependencies = {
  origin, redirectTo:origin+'/team/', deliveryReady:true,
  async getUser(token){ calls.push(['getUser', token]); return token === 'valid.user.jwt' ? A : null; },
  async rpc(name,args){
    calls.push([name,args]);
    if(name.endsWith('_list')) return {data:[],error:null};
    if(name.endsWith('_begin')) return {data:'reserved',error:null};
    if(name.endsWith('_finish')) return {data:args.p_recipient ?
      {invitation:{email:args.p_email,role:'editor',status:'pending',invited_at:'2026-12-14T00:00:00Z'}} :
      {code:'delivery_unavailable'},error:null};
    throw Error('unknown RPC');
  },
  async invite(email, redirect){ calls.push(['invite',email,redirect]); return {userId:T}; },
};
const request=(body,{reqOrigin=origin,auth='valid.user.jwt',method='POST'}={})=>new Request(origin+'/functions/v1/fleximp-invite',{
  method,headers:{origin:reqOrigin,Authorization:'Bearer '+auth,'content-type':'application/json'},
  ...(method==='POST'?{body:JSON.stringify(body)}:{}),
});
const send={action:'send',email:' Editor@FLEXKNIT.COM ',role:'editor'};
const handler=createInviteHandler(dependencies);
assert.equal((await handler(request({}, {method:'OPTIONS'}))).headers.get('Access-Control-Allow-Origin'),origin);
assert.equal((await handler(request(send,{reqOrigin:'https://foreign.example.test'}))).status,403);
assert.equal((await handler(request(send,{auth:'not.a.token'}))).status,401);
assert.equal((await handler(request({...send,email:'editor@flexknit.com.evil.example'}))).status,400);
assert.equal((await handler(request({...send,role:'admin'}))).status,400);
assert.equal((await handler(request({...send,email:'a'.repeat(3000)+'@flexknit.com'}))).status,400);
assert.equal(calls.filter(c=>c[0]==='invite').length,0);
assert.deepEqual(await (await handler(request({action:'list'}))).json(), {invitations:[],delivery_ready:true});
const off=createInviteHandler({...dependencies,deliveryReady:false});
assert.equal((await (await off(request(send))).json()).code,'mail_not_configured');
assert.equal(calls.filter(c=>c[0]==='invite').length,0);
const anon=createInviteHandler({...dependencies,rpc:async()=>({data:null,error:{code:'42501'}})});
assert.equal((await anon(request(send))).status,403);
assert.equal((await anon(request({action:'list'}))).status,403);
const conflict=createInviteHandler({...dependencies,rpc:async()=>({data:'invite_locked',error:null})});
assert.equal((await conflict(request(send))).status,409);
assert.equal(calls.filter(c=>c[0]==='invite').length,0);
let result=await handler(request({...send,redirectTo:'https://attacker.example.test',actor:T}));
assert.equal(result.status,201);
assert.equal((await result.json()).invitation.email,'editor@flexknit.com');
assert.deepEqual(calls.find(c=>c[0]==='invite'), ['invite','editor@flexknit.com',origin+'/team/']);
assert.equal(calls.find(c=>c[0]==='fleximp_invites_begin')[1].p_actor,A);
assert.equal(calls.find(c=>c[0]==='fleximp_invites_finish')[1].p_recipient,T);
let impossible=createInviteHandler({...dependencies,invite:async()=>({code:'email_address_not_authorized'})});
assert.equal((await impossible(request({...send,email:'editor@accord-knits.com'}))).status,503);
assert.equal(calls.at(-1)[1].p_definite_failure,true);
let uncertain=createInviteHandler({...dependencies,invite:async()=>{throw Error('Bearer SECRET NOT TO LOG');}});
result=await uncertain(request(send));
assert.equal(result.status,503);
assert.doesNotMatch(await result.text(),/SECRET/);
assert.equal(calls.at(-1)[1].p_definite_failure,false);
assert.equal(calls.at(-1)[1].p_recipient,null);
console.log('PASS: HTTP entry point; origin, JWT, Admin, mail guard, exact domains, roles, body limits, duplicate handling, fixed redirect and outcome errors.');
