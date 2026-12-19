'use strict';

/*
 * Mustajer Candidate 5.0.1 — dummy end-to-end verification.
 * Uses only the explicitly designated TEST database and synthetic records.
 * It does not run DDL or change the schema. It starts/restarts a local server
 * process against the supplied test environment, then removes its test shop.
 */
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const path = require('node:path');
const { Client } = require('pg');

const ROOT = __dirname;
const TEST_MODE = process.env.MUSTAJER_TEST_MODE === '1';
const TEST_DATABASE_CONFIRM = process.env.MUSTAJER_TEST_DATABASE_CONFIRM === 'I_UNDERSTAND_THIS_IS_DISPOSABLE';
const DATABASE_URL = process.env.DATABASE_URL;
const ADMIN_SECRET = process.env.ADMIN_SECRET;
const PORT = 37000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;
const DEVICE_ID = `dummy_device_${crypto.randomBytes(6).toString('hex')}`;
const SHOP_ID = `dummy_shop_${crypto.randomBytes(6).toString('hex')}`;
const PIN_RECOVERY = '82645193';
const PIN_SALT = crypto.randomBytes(16).toString('hex');
const PIN_HASH = crypto.pbkdf2Sync(PIN_RECOVERY, PIN_SALT, 150000, 32, 'sha256').toString('hex');
let server = null;
let failures = 0;
let passes = 0;
let recoveryRequestId = null;
let createdShop = false;
let shopName = 'محل اختبار وهمي';

function report(name, ok, detail='') {
  if (ok) passes++; else failures++;
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} | ${name}${detail ? ` | ${detail}` : ''}\n`);
}
function assert(condition, name, detail='') {
  report(name, !!condition, detail);
  if (!condition) throw new Error(`Test failed: ${name}${detail ? ` (${detail})` : ''}`);
}
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitForServer(child) {
  for (let i=0;i<60;i++) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    try { const r=await fetch(`${BASE}/health`); if(r.ok) return; } catch (_) {}
    await sleep(250);
  }
  throw new Error('server did not become healthy within 15 seconds');
}
function startServer(extraEnv={}) {
  server = spawn(process.execPath, [path.join(ROOT,'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), NODE_ENV: 'test', MUSTAJER_TEST_MODE: '1', ...extraEnv },
    stdio: ['ignore','pipe','pipe']
  });
  let logs='';
  server.stdout.on('data',d=>{logs+=d.toString();});
  server.stderr.on('data',d=>{logs+=d.toString();});
  server.__logs=()=>logs;
  return server;
}
async function stopServer() {
  if (!server || server.exitCode !== null) return;
  const child=server;
  child.kill('SIGTERM');
  await Promise.race([new Promise(resolve=>child.once('exit',resolve)),sleep(5000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
  server=null;
}
async function request(endpoint, {method='GET', body, key, admin=false, device=true}={}) {
  const headers={};
  if (body !== undefined) headers['content-type']='application/json';
  if (key) headers['idempotency-key']=key;
  if (admin) headers['x-admin-secret']=ADMIN_SECRET;
  else if (device) headers['x-device-id']=DEVICE_ID;
  const response=await fetch(`${BASE}${endpoint}`,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  const text=await response.text();
  let data; try{data=JSON.parse(text);}catch{data={raw:text};}
  return {status:response.status,data};
}
async function expectStatus(result, status, name) {
  assert(result.status===status,name,`expected HTTP ${status}, received ${result.status}; ${JSON.stringify(result.data)}`);
}

async function main() {
  if (!TEST_MODE || !TEST_DATABASE_CONFIRM) throw new Error('Safety stop: set MUSTAJER_TEST_MODE=1 and MUSTAJER_TEST_DATABASE_CONFIRM=I_UNDERSTAND_THIS_IS_DISPOSABLE only for a disposable TEST database.');
  if (!DATABASE_URL || !ADMIN_SECRET) throw new Error('Set DATABASE_URL and ADMIN_SECRET in the local test process environment; do not paste them into chat.');

  // Verify the server refuses to start without ADMIN_SECRET.
  const noSecretEnv={...process.env}; delete noSecretEnv.ADMIN_SECRET;
  const noSecret=spawnSync(process.execPath,[path.join(ROOT,'server.js')],{cwd:ROOT,env:{...noSecretEnv,PORT:String(PORT+1)},encoding:'utf8',timeout:5000});
  assert(noSecret.status===1 && /ADMIN_SECRET/.test(`${noSecret.stdout||''}${noSecret.stderr||''}`),'ADMIN_SECRET missing prevents startup');

  startServer();
  await waitForServer(server);
  report('server health/startup',true,'/health returned 200');

  const createBody={shopId:SHOP_ID,shopName,deviceId:DEVICE_ID,role:'manager',planType:'free',maxDevices:2};
  const created=await request('/api/admin/shops',{method:'POST',body:createBody,key:`dummy-create-${SHOP_ID}`,admin:true,device:false});
  await expectStatus(created,201,'create dummy shop and initial device license');
  createdShop=true;
  const verificationCode=created.data.verificationCode;
  assert(!!verificationCode,'creation returns synthetic verification code');

  const adminList=await request('/api/admin/shops',{admin:true,device:false});
  const listed=(adminList.data.shops||[]).find(x=>x.shopId===SHOP_ID);
  assert(!!listed && listed.licenses?.some(x=>x.deviceId===DEVICE_ID),'deviceId is bound to the creation license');

  const activated=await request('/api/auth/activate',{method:'POST',body:{code:verificationCode,deviceId:DEVICE_ID},key:`dummy-activate-${SHOP_ID}`,device:false});
  await expectStatus(activated,200,'activate initially bound device');

  const inventoryBody={items:[{id:'dummy_item_1',name:'معدة وهمية',quantity:10,available:10,price:100}]};
  const inv1=await request(`/api/shop/${SHOP_ID}/inventory`,{method:'PUT',body:inventoryBody,key:`dummy-inventory-${SHOP_ID}`});
  await expectStatus(inv1,200,'save inventory to inventory_items');
  const invRepeat=await request(`/api/shop/${SHOP_ID}/inventory`,{method:'PUT',body:inventoryBody,key:`dummy-inventory-${SHOP_ID}`});
  await expectStatus(invRepeat,200,'retry same operation with same idempotency key');
  assert(JSON.stringify(inv1.data.items)===JSON.stringify(invRepeat.data.items),'idempotent inventory retry returns same result');
  const changed=await request(`/api/shop/${SHOP_ID}/inventory`,{method:'PUT',body:{items:[{id:'dummy_item_1',name:'معدة مختلفة',quantity:10,available:10,price:100}]},key:`dummy-inventory-${SHOP_ID}`});
  await expectStatus(changed,409,'same key with different request content is rejected');
  const changedNewKey=await request(`/api/shop/${SHOP_ID}/inventory`,{method:'PUT',body:{items:[{id:'dummy_item_1',name:'معدة مختلفة',quantity:10,available:10,price:100}]},key:`dummy-inventory-different-${SHOP_ID}`});
  await expectStatus(changedNewKey,200,'different operation content uses a new key');
  // Restore canonical synthetic inventory name before transactional operations.
  await request(`/api/shop/${SHOP_ID}/inventory`,{method:'PUT',body:inventoryBody,key:`dummy-inventory-restore-${SHOP_ID}`});

  const shiftId=`dummy_shift_${SHOP_ID}`;
  const shift=await request(`/api/shop/${SHOP_ID}/shifts/open`,{method:'POST',body:{shiftId,workerName:'عامل تجريبي',periodKey:'dummy-period',openingCash:500,openingCurrency:'YER'},key:`dummy-shift-${SHOP_ID}`});
  await expectStatus(shift,201,'open and persist shift');

  const rentalId=`dummy_rental_${SHOP_ID}`;
  const rentalBody={rental:{id:rentalId,action:'create',itemId:'dummy_item_1',itemName:'معدة وهمية',quantity:1,billingMode:'daily',duration:1,unitPrice:100,amount:100,grossAmount:100,customer:'عميل وهمي',customerPhone:'700000000',guarantee:'اختبار',startDate:'2026-12-19',endDate:'2026-12-20',currency:'YER',status:'active',shiftId,walletMovements:[{id:`dummy_move_${SHOP_ID}`,amount:25,currency:'YER',type:'advance',customer:'عميل وهمي',shiftId}]}};
  const rental=await request(`/api/shop/${SHOP_ID}/rentals`,{method:'POST',body:rentalBody,key:`dummy-rental-${SHOP_ID}`});
  await expectStatus(rental,201,'create rental, allocate invoice, save wallet movement');
  assert(rental.data.rental?.invoiceNumber==='INV-000001','first invoice is INV-000001',rental.data.rental?.invoiceNumber);
  const rentalRetry=await request(`/api/shop/${SHOP_ID}/rentals`,{method:'POST',body:rentalBody,key:`dummy-rental-${SHOP_ID}`});
  await expectStatus(rentalRetry,201,'retry rental after simulated lost response');
  assert(rentalRetry.data.rental?.invoiceNumber==='INV-000001','rental retry does not consume another invoice number');

  const secondRentalBody={rental:{...rentalBody.rental,id:`${rentalId}_2`,walletMovements:[]}};
  const rental2=await request(`/api/shop/${SHOP_ID}/rentals`,{method:'POST',body:secondRentalBody,key:`dummy-rental2-${SHOP_ID}`});
  await expectStatus(rental2,201,'create distinct second rental');
  assert(rental2.data.rental?.invoiceNumber==='INV-000002','second invoice increments to INV-000002',rental2.data.rental?.invoiceNumber);

  const close=await request(`/api/shop/${SHOP_ID}/rentals`,{method:'POST',body:{rental:{id:rentalId,action:'close'}},key:`dummy-close-${SHOP_ID}`});
  await expectStatus(close,200,'close rental and return equipment to inventory');

  const maintenance=await request(`/api/shop/${SHOP_ID}/maintenance`,{method:'POST',body:{itemId:'dummy_item_1',quantity:2,reason:'اختبار صيانة',workerName:'عامل تجريبي',shiftId},key:`dummy-maintenance-${SHOP_ID}`});
  await expectStatus(maintenance,201,'save maintenance report and inventory adjustment');
  const withdrawal=await request(`/api/shop/${SHOP_ID}/withdrawals`,{method:'POST',body:{amount:10,currency:'YER',reason:'اختبار سحبية',recipient:'مستلم وهمي',workerName:'عامل تجريبي',shiftId},key:`dummy-withdrawal-${SHOP_ID}`});
  await expectStatus(withdrawal,201,'save withdrawal linked to shift');
  const shiftClose=await request(`/api/shop/${SHOP_ID}/shifts/${shiftId}/close`,{method:'POST',body:{closingCash:490},key:`dummy-shift-close-${SHOP_ID}`});
  await expectStatus(shiftClose,200,'close and persist shift');

  const settings=await request(`/api/shop/${SHOP_ID}/settings`,{method:'PUT',body:{branding:{shopName:'محل اختبار وهمي بعد التعديل',shopPhone:'700000000',shopAddr:'عنوان تجريبي'},rules:{maxDiscount:5,exchangeRate:1,pinRecoveryHash:PIN_HASH,pinRecoverySalt:PIN_SALT}},key:`dummy-settings-${SHOP_ID}`});
  await expectStatus(settings,200,'save settings and security credentials separately');
  shopName='محل اختبار وهمي بعد التعديل';
  assert(settings.data.rules?.pinRecoveryHash===PIN_HASH && settings.data.rules?.pinRecoverySalt===PIN_SALT,'PIN recovery hash and salt round-trip with original field names');
  const adminBranding=await request('/api/admin/shops/branding',{method:'POST',body:{shopId:SHOP_ID,shopName:'محل اختبار وهمي نهائي'},key:`dummy-admin-branding-${SHOP_ID}`,admin:true,device:false});
  await expectStatus(adminBranding,200,'admin branding updates shops.shop_name in transaction');
  shopName='محل اختبار وهمي نهائي';
  const bootstrap=await request(`/api/shop/${SHOP_ID}/bootstrap`);
  await expectStatus(bootstrap,200,'bootstrap reads shop operational records');
  assert(bootstrap.data.branding?.shopName===shopName,'manager branding updates shops.shop_name');
  assert(bootstrap.data.inventory?.length===1 && bootstrap.data.rentals?.length===2,'bootstrap returns inventory and rentals');
  assert(bootstrap.data.shifts?.some(x=>x.shiftId===shiftId),'bootstrap returns shift');
  assert(bootstrap.data.rentals?.[0]?.walletMovements?.some(x=>x.shiftId===shiftId),'wallet movement is saved with its shift');
  assert(bootstrap.data.maintenanceReports?.length===1 && bootstrap.data.withdrawals?.length===1,'bootstrap returns maintenance and withdrawals');

  const pinOk=await request(`/api/shop/${SHOP_ID}/pin-recovery/verify`,{method:'POST',body:{recoveryCode:PIN_RECOVERY},key:`dummy-pin-correct-${SHOP_ID}`});
  await expectStatus(pinOk,200,'PIN recovery accepts correct secret');
  for(let i=1;i<=5;i++){
    const bad=await request(`/api/shop/${SHOP_ID}/pin-recovery/verify`,{method:'POST',body:{recoveryCode:'00000000'},key:`dummy-pin-fail-${SHOP_ID}-${i}`});
    await expectStatus(bad,i===5?423:403,`PIN recovery failed attempt ${i}`);
    if(i===1){const retry=await request(`/api/shop/${SHOP_ID}/pin-recovery/verify`,{method:'POST',body:{recoveryCode:'00000000'},key:`dummy-pin-fail-${SHOP_ID}-${i}`});await expectStatus(retry,403,'PIN failure retry returns cached rejection');assert(retry.data.failedAttempts===bad.data.failedAttempts,'same PIN retry does not increment failure counter twice');}
  }
  const pinLocked=await request(`/api/shop/${SHOP_ID}/pin-recovery/verify`,{method:'POST',body:{recoveryCode:PIN_RECOVERY}});
  await expectStatus(pinLocked,423,'PIN recovery remains locked after five failures');

  const recoveryRequest=await request('/api/auth/forgot-password/request',{method:'POST',body:{deviceId:DEVICE_ID,shopId:SHOP_ID,role:'manager'},key:`dummy-recovery-request-${SHOP_ID}`,device:false});
  await expectStatus(recoveryRequest,201,'create password recovery request');
  recoveryRequestId=recoveryRequest.data.requestId;
  const issued=await request('/api/admin/recovery/issue',{method:'POST',body:{requestId:recoveryRequestId,shopId:SHOP_ID},key:`dummy-recovery-issue-${SHOP_ID}`,admin:true,device:false});
  await expectStatus(issued,200,'admin issues time-limited recovery code');
  assert(!!issued.data.recoveryCode,'recovery code returned to authorized admin');
  for(let i=1;i<=5;i++){
    const bad=await request('/api/auth/forgot-password/verify',{method:'POST',body:{requestId:recoveryRequestId,recoveryCode:'000000',deviceId:DEVICE_ID},key:`dummy-recovery-bad-${SHOP_ID}-${i}`,device:false});
    await expectStatus(bad,i===5?423:403,`password recovery failed attempt ${i}`);
    if(i===1){const retry=await request('/api/auth/forgot-password/verify',{method:'POST',body:{requestId:recoveryRequestId,recoveryCode:'000000',deviceId:DEVICE_ID},key:`dummy-recovery-bad-${SHOP_ID}-${i}`,device:false});await expectStatus(retry,403,'password recovery failure retry returns cached rejection');assert(retry.data.failedAttempts===bad.data.failedAttempts,'same recovery retry does not increment counter twice');}
  }

  // Verify persisted recovery expiry and failed-attempt counter without changing schema/data.
  const db=new Client({connectionString:DATABASE_URL,ssl:{rejectUnauthorized:true}});
  await db.connect();
  const recoveryRow=await db.query('SELECT failed_attempts, expires_at, status FROM recovery_requests WHERE request_id=$1',[recoveryRequestId]);
  assert(recoveryRow.rowCount===1 && Number(recoveryRow.rows[0].failed_attempts)===5,'recovery failed-attempt counter is committed despite HTTP rejection');
  assert(!!recoveryRow.rows[0].expires_at && new Date(recoveryRow.rows[0].expires_at).getTime()>Date.now(),'recovery code has a persisted expiry timestamp');
  await db.end();

  // Restart with a short test-only OTP lifetime so expiry is exercised without waiting 15 minutes.
  await stopServer();
  startServer({RECOVERY_CODE_TTL_MS:'60'});
  await waitForServer(server);
  report('restart server process',true,'server restarted against the same test database');
  const expiredRequest=await request('/api/auth/forgot-password/request',{method:'POST',body:{deviceId:DEVICE_ID,shopId:SHOP_ID,role:'manager'},key:`dummy-recovery-expiry-request-${SHOP_ID}`,device:false});
  await expectStatus(expiredRequest,201,'create second recovery request for expiry test');
  const expiredIssue=await request('/api/admin/recovery/issue',{method:'POST',body:{requestId:expiredRequest.data.requestId,shopId:SHOP_ID},key:`dummy-recovery-expiry-issue-${SHOP_ID}`,admin:true,device:false});
  await expectStatus(expiredIssue,200,'issue short-lived recovery code in test mode');
  await sleep(120);
  const expiredVerify=await request('/api/auth/forgot-password/verify',{method:'POST',body:{requestId:expiredRequest.data.requestId,recoveryCode:expiredIssue.data.recoveryCode,deviceId:DEVICE_ID},device:false});
  await expectStatus(expiredVerify,410,'expired recovery code is rejected');
  const dbExpiry=new Client({connectionString:DATABASE_URL,ssl:{rejectUnauthorized:true}});
  await dbExpiry.connect();
  const expiredRow=await dbExpiry.query('SELECT status, expires_at FROM recovery_requests WHERE request_id=$1',[expiredRequest.data.requestId]);
  assert(expiredRow.rowCount===1 && expiredRow.rows[0].status==='expired','expired recovery status persists in database');
  await dbExpiry.end();

  const afterRestart=await request(`/api/shop/${SHOP_ID}/bootstrap`);
  await expectStatus(afterRestart,200,'bootstrap after restart');
  assert(afterRestart.data.rentals?.length===2 && afterRestart.data.maintenanceReports?.length===1,'rentals and maintenance survive restart');
  assert(afterRestart.data.rules?.pinRecoveryHash===PIN_HASH && afterRestart.data.rules?.pinRecoverySalt===PIN_SALT,'security credentials survive restart and bootstrap');
  assert(afterRestart.data.rentals?.some(x=>x.invoiceNumber==='INV-000001'),'invoice number remains stable after restart');
  const rentalRetryAfterRestart=await request(`/api/shop/${SHOP_ID}/rentals`,{method:'POST',body:rentalBody,key:`dummy-rental-${SHOP_ID}`});
  await expectStatus(rentalRetryAfterRestart,201,'same idempotency operation retries after server restart');
  assert(rentalRetryAfterRestart.data.rental?.invoiceNumber==='INV-000001','retry after restart returns original invoice number');
  const lockedAfterRestart=await request(`/api/shop/${SHOP_ID}/pin-recovery/verify`,{method:'POST',body:{recoveryCode:PIN_RECOVERY}});
  await expectStatus(lockedAfterRestart,423,'PIN lock survives restart');

  const clear=await request(`/api/admin/shops/${SHOP_ID}/data`,{method:'DELETE',body:{confirmShopName:shopName},key:`dummy-clear-${SHOP_ID}`,admin:true,device:false});
  await expectStatus(clear,200,'clear operational data after exact shop-name confirmation');
  const retained=await request(`/api/admin/shops`,{admin:true,device:false});
  assert((retained.data.shops||[]).some(x=>x.shopId===SHOP_ID),'clear data retains shop account and license');
  const emptyBootstrap=await request(`/api/shop/${SHOP_ID}/bootstrap`);
  await expectStatus(emptyBootstrap,200,'shop remains accessible after operational data clear');
  assert((emptyBootstrap.data.inventory||[]).length===0 && (emptyBootstrap.data.rentals||[]).length===0,'clear removes inventory and rentals');

  const deleted=await request(`/api/admin/shops/${SHOP_ID}`,{method:'DELETE',body:{confirmShopName:shopName},admin:true,device:false});
  await expectStatus(deleted,200,'delete dummy shop after exact shop-name confirmation');
  const deleteRetry=await request(`/api/admin/shops/${SHOP_ID}`,{method:'DELETE',body:{confirmShopName:shopName},key:`dummy-delete-${SHOP_ID}`,admin:true,device:false});
  await expectStatus(deleteRetry,200,'retry completed shop deletion returns idempotent success');
  report('dummy shop cleanup','synthetic shop and related rows removed');

  await stopServer();
  process.stdout.write(`\nRESULT | ${passes} passed | ${failures} failed\n`);
  if(failures) process.exitCode=1;
}

main().catch(async error=>{
  process.stderr.write(`\nABORT | ${error.stack||error.message}\n`);
  failures++;
  if(createdShop && server && server.exitCode===null){try{const cleanup=await request(`/api/admin/shops/${SHOP_ID}`,{method:'DELETE',body:{confirmShopName:shopName},admin:true,device:false});report('failure cleanup',cleanup.status===200,`HTTP ${cleanup.status}`);}catch(cleanupError){process.stderr.write(`CLEANUP WARNING | ${cleanupError.message}\n`);}}
  await stopServer();
  process.stdout.write(`\nRESULT | ${passes} passed | ${failures} failed (aborted)\n`);
  process.exitCode=1;
});
