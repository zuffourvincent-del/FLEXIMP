import assert from 'node:assert/strict';
import {staffHandler} from '../supabase/functions/fleximp-staff-account/handler.mjs';
const calls=[];
const handler=staffHandler({
 caller: async jwt => jwt==='fixture-admin' ? {
  assign: async (...args)=>{calls.push(['assign',...args]);return true},
  target: async email=>email==='editor@flexknit.com' ? 'fixture-editor-id' : null,
 } : null,
 create: async (...args)=>{calls.push(['create',args[0]]);return 'created'},
 reset: async (...args)=>{calls.push(['reset',args[0]]);return true}
});
const req=(input,jwt='fixture-admin',origin='https://zuffourvincent-del.github.io')=>handler(new Request('https://example.test',{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+jwt},body:JSON.stringify(input)}));
const input={email:'soonil@flexknit.com',password:'not-a-real-password',role:'editor',action:'create'};
assert.equal((await req(input,'fixture-editor')).status,403);
assert.equal((await req(input,'fixture-admin','https://other.test')).status,403);
assert.equal((await (await req({...input,role:'admin'})).json()).code,'invalid');
assert.equal((await (await req({...input,email:'external@example.test'})).json()).code,'invalid');
assert.equal((await (await req({...input,password:'x'})).json()).code,'invalid');
assert.equal(calls.length,0);
assert.equal((await (await req(input)).json()).ok,true);
assert.deepEqual(calls,[['create','soonil@flexknit.com'],['assign','soonil@flexknit.com','editor']]);
assert.equal((await (await req({...input,action:'reset',email:'admin@flexknit.com'})).json()).code,'not_staff');
assert.equal((await (await req({...input,action:'reset',email:'editor@flexknit.com'})).json()).ok,true);
assert.deepEqual(calls.at(-1),['reset','fixture-editor-id']);
console.log('PASS: staff changes require an Admin and cannot reset another Admin.');
