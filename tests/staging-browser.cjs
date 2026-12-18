const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {chromium} = require('playwright');
const base = process.env.FLEXIMP_URL || 'http://127.0.0.1:8767/team/';
const roles = new Map([['admin@flexknit.com','admin'],['editor@flexknit.com','editor'],['viewer@flexknit.com','viewer']]);
let revision = 0;
let orders = [];
const invitations = [];
const ok = data => ({data, error:null});
const err = code => ({data:null, error:{code}});
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args:['--no-sandbox']
  });
  const errors=[];
  const mobile=async ()=> {
    const page=await browser.newPage({viewport:{width:390,height:844},acceptDownloads:true});
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(7000);
    return page;
  };
  try {
    const unconfigured = await mobile();
    await unconfigured.route(url => url.pathname.endsWith('/config.js'), route=>route.fulfill({contentType:'application/javascript',body:'window.FLEXIMP_CONFIG={};'}));
    await unconfigured.goto(base);
    assert.match(await unconfigured.title(),/YDT - Yarn Delivery Tracking/);
    assert.equal(await unconfigured.locator('img[src="../assets/ydt-icon.svg"]').first().evaluate(i=>i.naturalWidth>0),true);
    assert.match(await unconfigured.locator('#session-message').innerText(),/not connected/);
    assert.equal(await unconfigured.locator('#workspace').isVisible(),false);
    await unconfigured.close();
    const connect=async (email, upgrades=true)=>{
      const page=await mobile();
      await page.exposeFunction('fixtureRPC', (op, payload)=> {
        const role = roles.get(email);
        if (!role) return err('42501');
        if (op==='state') return ok({role,revision,orders,supplier_names:['Synthetic directory supplier']});
        if (op==='save') {
          if (role==='viewer') return err('42501');
          if (payload.revision!==revision) return err('40001');
          orders=payload.orders;
          revision+=1;
          return ok({role,revision,orders});
        }
        if (op==='activity' && role==='admin') {
          return ok(payload.p_action==='deleted' ? [{event_id:1,event_type:'deleted',ypo:'YPO-DELETED',occurred_at:'2026-12-01T10:00:00Z',actor_email:'admin@flexknit.com',changes:{}}] :
            [{event_id:2,event_type:'updated',ypo:'ADMIN-CHANGE',occurred_at:'2026-12-01T10:00:00Z',actor_email:'editor@flexknit.com',changes:{readyDate:{old:'2027-01-07',new:'2027-01-08'}}}]);
        }
        if (op==='staff' && role==='admin') return ok({ok:true,code:payload.action});
        if (op==='password') return payload===14 ? ok({}) : err('400');
        if (op==='history') return ok([{event_type:'updated', occurred_at:'2026-12-01T10:00:00Z', actor_email:'editor@flexknit.com', changes:{paid:{old:'Pending',new:'Paid'}}}]);
        if (op==='invitations' && role==='admin') return ok({invitations,delivery_ready:true});
        if (op==='invite' && role==='admin') {
          const invitation = {...payload,status:'pending'};
          invitations.push(invitation);
          return ok({invitation});
        }
        if (op==='members' && role==='admin') return ok([...roles].map(([member,role])=>({email:member,role,self:member===email})));
        if (op==='access' && role==='admin') {
          if (payload.role) roles.set(payload.email,payload.role);
          else roles.delete(payload.email);
          return ok(null);
        }
        return err('42501');
      });
      await page.route(url => url.pathname.endsWith('/config.js'),route=>route.fulfill({contentType:'application/javascript',body:'window.FLEXIMP_CONFIG={teamAdditions:'+upgrades+'};'}));
      await page.route(url => url.pathname.endsWith('/cloud.js'),route=>route.fulfill({contentType:'application/javascript',body:`
        let callback;
        window.FLEXIMP_CLOUD = {
          onSession: cb => { callback=cb; setTimeout(()=>cb(null),0); },
          passwordSignIn: async (email,password) => { if (password !== 'synthetic-test-password') return {error:{code:'invalid_credentials'}}; setTimeout(()=>callback(email),25); return {error:null}; },
          staffAccount: details => fixtureRPC('staff',details),
          setPassword: password => fixtureRPC('password',password.length),
          activity: filters => fixtureRPC('activity',filters),
          signIn: async email => { setTimeout(()=>callback(email),25); return {error:null}; },
          signOut: async () => { callback(null); return {error:null}; },
          load: () => fixtureRPC('state'),
          save: (revision,orders) => fixtureRPC('save',{revision,orders}),
          history: id => fixtureRPC('history',{id}),
          invitations: () => fixtureRPC('invitations'),
          invite: (email,role) => fixtureRPC('invite',{email,role}),
          members: () => fixtureRPC('members'),
          setMember: (email,role) => fixtureRPC('access',{email,role})
        };`}));
      await page.goto(base);
      await page.locator('#login-username').fill(email.split('@')[0]);
      await page.locator('#login-password').fill('synthetic-test-password');
      await page.locator('#password-sign-in').click();
      return page;
    };
    const guest = await connect('unassigned@flexknit.com');
    await guest.getByText('This account has no YDT role.').waitFor();
    assert.equal(await guest.locator('#workspace').isVisible(),false);
    const compatibility = await connect('admin@flexknit.com', false);
    await compatibility.locator('#workspace').waitFor();
    await compatibility.locator('#btn-add-import').click();
    assert.equal(await compatibility.locator('#f-follow-up-owner').isVisible(),false);
    await compatibility.locator('#f-ypo').fill('BASELINE-OK');
    assert.equal(await compatibility.locator('#f-supplier option').filter({hasText:'Synthetic directory supplier'}).count(),1);
    assert.equal(await compatibility.locator('#f-origin').inputValue(),'');
    await compatibility.locator('#f-supplier').selectOption('__NEW__');
    await compatibility.locator('#f-supplier-new').fill('Synthetic supply company');
    await compatibility.locator('#f-origin').selectOption('CN');
    await compatibility.locator('#f-buyer').fill('Synthetic buyer');
    await compatibility.locator('#f-usd').fill('12');
    await compatibility.locator('#order-form [type=submit]').click();
    await compatibility.getByText('Synced · revision 1').waitFor();
    assert.equal(Object.hasOwn(orders[0],'nextAction'),false);
    assert.equal(await compatibility.locator('[data-action="history"]').count(),0);
    await compatibility.locator('#open-team').click();
    assert.equal(await compatibility.locator('#invite-form').isVisible(),false);
    await compatibility.close();
    revision=0; orders=[];
    const admin = await connect('admin@flexknit.com');
    await admin.locator('#workspace').waitFor();
    const editor = await connect('editor@flexknit.com');
    await editor.locator('#workspace').waitFor();
    const viewer = await connect('viewer@flexknit.com');
    await viewer.locator('#workspace').waitFor();
    assert.equal(await viewer.locator('#role-label').innerText(),'Viewer');
    assert.equal(await viewer.locator('#btn-add-import').isVisible(),false);
    assert.equal(await viewer.locator('#open-team').isVisible(),false);
    const button = editor.locator('#btn-add-import');
    await button.click();
    await editor.locator('#f-ypo').fill('TEST-YPO-1');
    assert.equal(await editor.locator('#f-supplier option').filter({hasText:'Synthetic directory supplier'}).count(),1);
    assert.equal(await editor.locator('#f-origin').inputValue(),'');
    await editor.locator('#f-supplier').selectOption('__NEW__');
    await editor.locator('#f-supplier-new').fill('Synthetic supply company');
    await editor.locator('#f-origin').selectOption('CN');
    await editor.locator('#f-buyer').fill('Synthetic buyer');
    await editor.locator('#f-ready-date').fill('2027-01-08');
    await editor.locator('#f-usd').fill('42');
    await editor.locator('#f-etd').fill('2020-01-01');
    await editor.locator('#f-eta').fill('2020-01-02');
    await editor.locator('#f-follow-up-owner').fill('Pilot owner');
    await editor.locator('#f-next-action').fill('Confirm new ETA');
    await editor.locator('#order-form [type=submit]').click();
    await editor.getByText('Synced · revision 1').waitFor();
    assert.equal(orders[0].ypo,'TEST-YPO-1');
    assert.equal(orders[0].readyDate,'2027-01-08');
    assert.deepEqual((await editor.locator('thead th').allTextContents()).slice(2,6),['Supplier','Ready Date','Mode of Payment','Buyer Name']);
    assert.deepEqual(await editor.locator('#orders-tbody tr').first().locator('td').nth(3).locator('input').getAttribute('aria-label'),'Ready Date for TEST-YPO-1');
    assert.equal(await editor.locator('#orders-tbody tr').first().locator('td').nth(4).locator('[data-action=payment-mode]').count(),1);
    await viewer.locator('#refresh-orders').click();
    await viewer.getByText('TEST-YPO-1',{exact:true}).waitFor();
    assert.equal(orders[0].followUpOwner,'Pilot owner');
    assert.equal(orders[0].nextAction,'Confirm new ETA');
    await viewer.locator('#filter-attention').selectOption('late');
    await viewer.getByText('Overdue',{exact:true}).waitFor();
    await viewer.getByText('Confirm new ETA',{exact:true}).waitFor();
    await viewer.locator('#filter-attention').selectOption('unpaid');
    await viewer.locator('.work-pill').filter({hasText:'Unpaid'}).waitFor();
    await viewer.locator('#filter-attention').selectOption('missing');
    await viewer.locator('#orders-empty').waitFor();
    await viewer.locator('#filter-attention').selectOption('all');
    await viewer.locator('button[data-action=history]').click();
    await viewer.getByText('Payment status: Unpaid → Paid',{exact:true}).waitFor();
    await viewer.locator('#history-dialog').getByRole('button',{name:'Close'}).click();
    await viewer.locator('button[data-action=history]').click();
    await viewer.getByText('Payment status: Unpaid → Paid',{exact:true}).waitFor();
    await viewer.locator('#history-dialog').press('Escape');
    await viewer.locator('#history-list li').waitFor({state:'detached'});
    assert.equal(await viewer.locator('#history-list li').count(),0);
    assert.equal(await viewer.locator('button[data-action=edit]').isDisabled(),true);
    assert.equal(await viewer.getByLabel('Ready Date for TEST-YPO-1').inputValue(),'2027-01-08');
    assert.equal(await viewer.getByLabel('Ready Date for TEST-YPO-1').isDisabled(),true);
    assert.equal(await editor.locator('button[data-action=delete]').isVisible(),false);
    console.log('PASS: sign-in UI, unassigned user, three roles, creating and reading across browser sessions.');
    await editor.locator('button[data-action=edit]').click();
    await editor.locator('#f-ypo').fill('EDITOR-OLD-COPY');
    await admin.locator('#refresh-orders').click();
    await admin.locator('button[data-action=edit]').click();
    await admin.locator('#f-ypo').fill('ADMIN-CHANGE');
    await admin.locator('#order-form [type=submit]').click();
    await admin.getByText('Synced · revision 2').waitFor();
    await editor.locator('#order-form [type=submit]').click();
    await editor.locator('#toast-msg').getByText('Another user saved first.',{exact:false}).waitFor();
    assert.equal(orders[0].ypo,'ADMIN-CHANGE');
    assert.equal(await editor.locator('#save-recovery').isVisible(),true);
    await editor.locator('#btn-cancel-modal').click();
    const [dl] = await Promise.all([editor.waitForEvent('download'),editor.locator('#save-recovery').click()]);
    assert.equal(JSON.parse(await fs.readFile(await dl.path(),'utf8')).orders[0].ypo,'EDITOR-OLD-COPY');
    console.log('PASS: stale save did not overwrite changes; unsaved edit could be downloaded.');
    await admin.locator('#open-password').click();
    await admin.locator('#new-password').fill('fixture-set-12');
    await admin.locator('#confirm-password').fill('fixture-set-12');
    await admin.locator('#save-password').click();
    await admin.getByText('Password saved.',{exact:false}).waitFor();
    await admin.locator('#password-dialog').getByRole('button',{name:'Close'}).click();
    await admin.locator('#open-team').click();
    await admin.locator('#open-activity').click();
    await admin.getByText('Edited · ADMIN-CHANGE',{exact:true}).waitFor();
    await admin.getByText('Ready date: 07/01/27 → 08/01/27',{exact:true}).waitFor();
    await admin.locator('#activity-action').selectOption('deleted');
    await admin.getByRole('button',{name:'Apply filters'}).click();
    await admin.getByText('Deleted · YPO-DELETED',{exact:true}).waitFor();
    await admin.locator('#activity-dialog').getByRole('button',{name:'Close'}).click();
    await admin.locator('#open-team').click();
    await admin.getByText('viewer@flexknit.com · viewer · username: viewer',{exact:true}).waitFor();
    await admin.getByText('Create or reset a staff account',{exact:true}).click();
    await admin.locator('#staff-email').fill('fixture@accord-knits.com');
    await admin.locator('#staff-password').fill('synthetic-staff-password');
    admin.once('dialog',d=>d.accept());
    await admin.locator('#save-staff').click();
    await admin.getByText('Saved. Username: accord:fixture. No email sent.',{exact:true}).waitFor();
    assert.equal(await admin.locator('#staff-password').inputValue(),'');
    await admin.getByText('Previous email invitation tools',{exact:true}).click();
    await admin.getByText('No invitations sent from YDT yet.').waitFor();
    await admin.locator('#invite-email').fill('outside@example.test');
    await admin.locator('#send-invite').click();
    await admin.getByText('Use a Flexknit or Accord Knits work address.').waitFor();
    assert.equal(invitations.length,0);
    await admin.locator('#invite-email').fill('pilot@accord-knits.com');
    await admin.locator('#invite-role').selectOption('editor');
    admin.once('dialog',d=>d.accept());
    await admin.locator('#send-invite').click();
    await admin.getByText('pilot@accord-knits.com · editor · Pending acceptance',{exact:true}).waitFor();
    assert.equal(invitations.length,1);
    await admin.locator('#member-email').fill('viewer@flexknit.com');
    await admin.locator('#member-role').selectOption('editor');
    await admin.locator('#save-member').click();
    await admin.getByText('viewer@flexknit.com · editor · username: viewer',{exact:true}).waitFor();
    await viewer.locator('#refresh-orders').click();
    await viewer.locator('#role-label').filter({hasText:'Editor'}).waitFor();
    await viewer.locator('#sign-out').click();
    await viewer.locator('#sign-in-screen').waitFor();
    assert(!await viewer.locator('#orders-tbody').innerText());
    console.log('PASS: Admin access management and data cleared on sign-out.');
    // A fresh, empty workspace may migrate old local records, but only after confirmation.
    revision = 0;
    orders = [];
    const migrator = await connect('admin@flexknit.com');
    await migrator.locator('#workspace').waitFor();
    const legacy = [{id:'legacy-1',ypo:'LEGACY-TEST',supplier:'Synthetic supplier',mode:'SEA',
      etd:'2026-12-01',eta:'2026-12-06',baseEta:'2026-12-01',delayDays:5,usd:9}];
    await migrator.evaluate(legacy=>localStorage.setItem('flexknit_simple_orders_v9',JSON.stringify(legacy)),legacy);
    await migrator.locator('#data-tools summary').click();
    const dismissed = new Promise((res,rej)=>migrator.once('dialog',d=>d.dismiss().then(res,rej)));
    await migrator.locator('#btn-migrate').click();
    await dismissed;
    assert.equal(orders.length,0);
    await migrator.locator('#data-tools summary').click();
    const accepted = new Promise((res,rej)=>migrator.once('dialog',d=>d.accept().then(res,rej)));
    await migrator.locator('#btn-migrate').click();
    await accepted;
    await migrator.getByText('LEGACY-TEST',{exact:true}).waitFor();
    assert.deepEqual(orders,legacy);
    assert.deepEqual(await migrator.evaluate(()=>JSON.parse(localStorage.getItem('flexknit_simple_orders_v9'))),legacy);
    const csv = 'YPO Ref,Supplier,ETD,ETA,Ready Date,Mode,Invoice Value (USD),Follow-up Owner,Next Action\nSHEET-TEST,Synthetic supplier,01/12/26,2026-12-05,29/11/26,SEA,42.50,Test owner,Check date\n';
    await migrator.locator('#input-import-file').setInputFiles({name:'test.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
    await migrator.getByText('SHEET-TEST',{exact:true}).waitFor();
    assert.equal(orders.find(x=>x.ypo==='SHEET-TEST').etd,'2026-12-01');
    assert.equal(orders.find(x=>x.ypo==='SHEET-TEST').usd,42.5);
    assert.equal(orders.find(x=>x.ypo==='SHEET-TEST').followUpOwner,'Test owner');
    assert.equal(orders.find(x=>x.ypo==='SHEET-TEST').nextAction,'Check date');
    assert.equal(orders.find(x=>x.ypo==='SHEET-TEST').readyDate,'2026-11-29');
    await migrator.getByLabel('Ready Date for SHEET-TEST').fill('2026-11-30');
    await migrator.getByText('Synced · revision 3').waitFor();
    assert.equal(orders.find(x=>x.ypo==='SHEET-TEST').readyDate,'2026-11-30');
    await migrator.getByLabel('Ready Date for SHEET-TEST').fill('');
    await migrator.getByText('Synced · revision 4').waitFor();
    assert.equal(orders.find(x=>x.ypo==='SHEET-TEST').readyDate,'');
    assert.deepEqual(errors,[]);
    console.log('PASS: confirmed migration preserves old browser data, and CSV order dates and cents survive import.');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
