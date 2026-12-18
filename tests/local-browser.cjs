const assert = require('node:assert/strict');
const {chromium} = require('playwright');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']});
 try {
  const context=await browser.newContext({viewport:{width:390,height:844},acceptDownloads:true});
  const page=await context.newPage();
  page.setDefaultTimeout(7000);
  const errors=[],net=[];
  page.on('pageerror', e=>{console.error(e); errors.push(e.message)});
  page.on('request', r=>net.push(r.url()));
  const url=process.env.FLEXIMP_LOCAL_URL || 'http://127.0.0.1:8877/local/';
  await page.goto(url);
  assert.equal(await page.locator('input[type=email]').count(),0);
  await page.getByText('Saved on this browser only').waitFor();
  assert.deepEqual((await page.locator('thead th').allTextContents()).slice(2,6),['Supplier','Ready Date','Mode of Payment','Buyer Name']);
  await page.locator('#btn-add-import').click();
  await page.locator('#f-ypo').fill('LOCAL-TEST');
  await page.locator('#f-supplier-new').fill('Synthetic supplier');
  await page.locator('#f-buyer').fill('Synthetic buyer');
  await page.locator('#f-usd').fill('100');
  await page.locator('#f-ready-date').fill('2027-02-08');
  await page.locator('#order-form [type=submit]').click();
  await page.getByText('LOCAL-TEST',{exact:true}).waitFor();
  await page.reload();
  const date=page.getByLabel('Ready Date for LOCAL-TEST');
  assert.equal(await date.inputValue(),'2027-02-08');
  await date.fill('2027-02-09');
  await page.getByText('Order saved in this browser').waitFor();
  const fresh=await browser.newPage();
  await fresh.goto(url);
  assert.equal(await fresh.getByText('LOCAL-TEST',{exact:true}).count(),0);
  for (const req of net) assert.equal(new URL(req).origin,new URL(url).origin);
  await page.evaluate(()=>localStorage.setItem('flexknit_simple_orders_v9',JSON.stringify([{id:'legacy',ypo:'ORIGINAL-TEST',supplier:'Legacy supplier'}])));
  await page.reload();
  assert.equal(await page.getByLabel('Ready Date for LOCAL-TEST').inputValue(),'2027-02-09');
  await page.locator('button[data-action=delete]').click();
  // Reload from a fresh local slot to exercise the explicitly confirmed copy.
  await page.evaluate(()=>localStorage.removeItem('fleximp_local_orders_v1'));
  await page.reload();
  await page.locator('#data-tools summary').click();
  page.once('dialog',d=>d.accept());
  await page.locator('#btn-migrate').click();
  await page.getByText('ORIGINAL-TEST',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('flexknit_simple_orders_v9'))[0].ypo),'ORIGINAL-TEST');
  assert.deepEqual(errors,[]);
  console.log('PASS: no login or external requests; local dates persist; clean contexts stay empty; original copy preserved.');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
