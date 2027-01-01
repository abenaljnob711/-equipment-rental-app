'use strict';

// Mustajer Candidate 5.0.1 — PostgreSQL repository-backed server (Stage B review).
// Repository-backed persistence; no mutable in-memory business state or snapshots.

const express = require('express');
const cors = require('cors');
const crypto = require('node:crypto');
const path = require('node:path');
const Store = require('./pg-store');
const { evaluateHalfDayPolicy } = require('./half-day-policy');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_SECRET = String(process.env.ADMIN_SECRET || '').trim();
const RECOVERY_CODE_TTL_MS = Math.max(1, Number(process.env.RECOVERY_CODE_TTL_MS) || 15 * 60 * 1000);
app.use(cors());
app.use(express.json({ limit: '5mb' }));
// Serve shared browser modules explicitly; the app intentionally has no broad static directory.
app.get('/mustajer-feature-center.js',(req,res)=>res.type('application/javascript').sendFile(path.join(__dirname,'mustajer-feature-center.js')));
app.get('/capacitor-app-bridge.js',(req,res)=>res.type('application/javascript').sendFile(path.join(__dirname,'capacitor-app-bridge.js')));
app.get('/mustajer-device-lock.js',(req,res)=>res.type('application/javascript').sendFile(path.join(__dirname,'mustajer-device-lock.js')));

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const now = () => new Date();
const adenParts = (date=new Date()) => { const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Aden',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date).map(x=>[x.type,x.value])); return {date:`${p.year}-${p.month}-${p.day}`,time:`${p.hour}:${p.minute}`,second:p.second}; };
const adenNextDate = date => { const [y,m,d]=String(date).split('-').map(Number),x=new Date(Date.UTC(y,m-1,d+1)); return `${x.getUTCFullYear()}-${String(x.getUTCMonth()+1).padStart(2,'0')}-${String(x.getUTCDate()).padStart(2,'0')}`; };
const iso = value => value ? new Date(value).toISOString() : null;
const sha256 = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const generateId = prefix => `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
const generateSixDigitCode = () => String(crypto.randomInt(100000, 999999));
const VALID_CURRENCIES = ['YER','SAR','USD','AED','KWD','QAR','BHD','OMR','JOD','EGP'];
const normCurrency = (v, fallback='YER') => VALID_CURRENCIES.includes(String(v)) ? String(v) : fallback;

function shopOut(r) {
  if (!r) return null;
  return { shopId:r.shop_id, shopName:r.shop_name, logoData:r.logo_data, maxDevices:r.max_devices,
    planType:r.plan_type, months:r.months, days:r.days, subscriptionPrice:Number(r.subscription_price),
    subscriptionCurrency:r.subscription_currency, expiresAt:iso(r.expires_at), active:r.active,
    createdAt:iso(r.created_at), updatedAt:iso(r.updated_at) };
}
function licenseOut(r, includeHash=false) {
  if (!r) return null;
  const x={ shopId:r.shop_id, id:r.id, role:r.role, deviceId:r.device_id, active:r.active,
    createdAt:iso(r.created_at), activatedAt:iso(r.activated_at), updatedAt:iso(r.updated_at) };
  if (includeHash) x.verificationCodeHash=r.verification_code_hash;
  return x;
}
function securityCredentialsOut(r) {
  if (!r) return { pinRecoveryHash:'', pinRecoverySalt:'', pinRecoveryExpiresAt:null, pinRecoveryFailedAttempts:0, pinRecoveryMaxAttempts:5, pinRecoveryLockedUntil:null };
  return { pinRecoveryHash:r.worker_pin_recovery_hash||'', pinRecoverySalt:r.worker_pin_recovery_salt||'',
    pinRecoveryExpiresAt:iso(r.recovery_expires_at), pinRecoveryFailedAttempts:Number(r.failed_attempts||0),
    pinRecoveryMaxAttempts:Number(r.max_attempts||5), pinRecoveryLockedUntil:iso(r.locked_until) };
}
function publicRules(rules, credentials) {
  return { ...(rules||{}), ...securityCredentialsOut(credentials) };
}
function recoveryOut(r) {
  if (!r) return null;
  return { requestId:r.request_id, shopId:r.shop_id, deviceId:r.device_id, role:r.role,
    status:r.status, createdAt:iso(r.created_at), issuedAt:iso(r.issued_at),
    verifiedAt:iso(r.verified_at), expiresAt:iso(r.expires_at), failedAttempts:r.failed_attempts };
}
function inventoryOut(r, halfDayMap={}) { return { id:r.id, name:r.name, quantity:r.quantity, qty:r.quantity, total:r.quantity, available:r.available, price:Number(r.price), minimumPrice:Number(r.minimum_price||0), allowHalfDay:!Object.prototype.hasOwnProperty.call(halfDayMap,String(r.id)) || halfDayMap[String(r.id)]===true }; }
function movementOut(r) { return { id:r.id, rentalId:r.rental_id, amount:Number(r.amount), currency:r.currency, type:r.type,
  workerName:r.worker_name, cashBoxName:r.cash_box_name, customer:r.customer, receivedAt:iso(r.received_at), shiftId:r.shift_id }; }
function shiftOut(r) { return { shiftId:r.id, id:r.id, deviceId:r.device_id, workerName:r.worker_name, periodKey:r.period_key, openingCash:Number(r.opening_cash), openingCurrency:r.opening_currency, status:r.status, openedAt:iso(r.opened_at), closedAt:iso(r.closed_at), closingCash:r.closing_cash==null?null:Number(r.closing_cash), expiredAt:iso(r.expired_at) }; }
function maintenanceOut(r) { return { id:r.id, itemId:r.item_id, itemName:r.item_name, quantity:r.quantity, reason:r.reason, workerName:r.worker_name, shiftId:r.shift_id, status:r.status, decidedAt:iso(r.decided_at), decidedBy:r.decided_by, replacementAdded:r.replacement_added, createdAt:iso(r.created_at) }; }
function withdrawalOut(r) { return { id:r.id, shiftId:r.shift_id, amount:Number(r.amount), currency:r.currency, reason:r.reason, recipient:r.recipient, workerName:r.worker_name, status:r.status, decidedAt:iso(r.decided_at), decidedBy:r.decided_by, createdAt:iso(r.created_at) }; }
async function listShopMovements(repo, shopId) { const result=await repo.query('SELECT shop_id,id,rental_id,amount,currency,type,worker_name,cash_box_name,customer,received_at,shift_id FROM rental_wallet_movements WHERE shop_id=$1 ORDER BY received_at,id',[shopId]); return result.rows; }
function rentalOut(r, movements=[]) {
  if (!r) return null;
  const amount=Number(r.amount), customer=r.customer || '', itemName=r.item_name;
  const gross=Number(r.gross_amount ?? r.amount), discount=Number(r.discount_total||0);
  const movementTotal=movements.reduce((sum,m)=>sum+Number(m.amount||0),0);
  const totalPaid=movements.length?(movements.some(m=>m.type==='advance')?movementTotal:Number(r.deposit_amount||0)+movementTotal):Number(r.deposit_amount||0);
  return { id:r.id, rentalId:r.id, itemId:r.item_id, itemName, equipmentName:itemName,
    quantity:r.quantity, qty:r.quantity, billingMode:r.billing_mode, duration:Number(r.duration), unitPrice:Number(r.unit_price),
    amount, advanceAmount:amount, grossTotal:Number(r.gross_amount ?? r.amount), grossAmount:Number(r.gross_amount ?? r.amount), discountType:r.discount_type,
    discountAmount:r.discount_amount==null?null:Number(r.discount_amount), dailyDiscountAmount:r.daily_discount_amount==null?null:Number(r.daily_discount_amount),
    fixedDiscountAmount:r.fixed_discount_amount==null?null:Number(r.fixed_discount_amount), discountTotal:r.discount_total==null?null:Number(r.discount_total),
    halfDayAdjustment:r.half_day_adjustment==null?null:Number(r.half_day_adjustment), customer, clientName:customer, customerName:customer,
    customerPhone:r.customer_phone, phone:r.customer_phone, guarantee:r.guarantee, startDate:r.start_date, endDate:r.end_date,
    startTime:r.start_time, endTime:r.end_time, currency:r.currency, depositAmount:r.deposit_amount==null?null:Number(r.deposit_amount), totalPaid, remainingAmount:Math.max(0,gross-discount-totalPaid),
    exchangeRate:r.exchange_rate==null?null:Number(r.exchange_rate), accountStatus:r.account_status, accountedAt:iso(r.accounted_at),
    accountedBy:r.accounted_by, equipmentReturned:r.equipment_returned, returnedAt:iso(r.returned_at), returnedBy:r.returned_by,
    returnInventoryApplied:r.return_inventory_applied, closedAt:iso(r.closed_at), status:r.status, returned:r.equipment_returned===true, cashBox:r.cash_box,
    cashBoxName:r.cash_box_name, cashBoxReceiver:r.cash_box_receiver, lastReceivedAmount:r.last_received_amount==null?null:Number(r.last_received_amount),
    lastReceivedAt:iso(r.last_received_at), notes:r.notes, workerName:r.worker_name, shiftId:r.shift_id, deviceId:r.device_id,
    invoiceNumber:`INV-${String(r.invoice_number).padStart(6,'0')}`, createdAt:iso(r.created_at), updatedAt:iso(r.updated_at), walletMovements:movements };
}
function subscriptionStatus(shop) {
  if (!shop || !shop.active) return {active:false,expired:false,remainingDays:0,status:'inactive'};
  if (shop.planType==='free' || !shop.expiresAt) return {active:true,expired:false,remainingDays:null,status:'active'};
  const ms=new Date(shop.expiresAt).getTime()-Date.now(), expired=ms<=0;
  return {active:!expired,expired,remainingDays:expired?0:Math.ceil(ms/86400000),status:expired?'expired':'active'};
}
function expiry({planType='months',months=1,days=null}) {
  if(planType==='free') return null;
  const d=new Date(); if(days!=null && Number(days)>0) d.setTime(d.getTime()+Number(days)*86400000);
  else d.setMonth(d.getMonth()+Math.max(1,Number(months)||1)); return d.toISOString();
}
function readAdminSecret(req) {
  const encoded=req.headers['x-admin-secret-encoded'];
  if(typeof encoded==='string' && encoded) {
    if(!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
    try {
      const bytes=Buffer.from(encoded,'base64url');
      if(bytes.toString('base64url')!==encoded) return null;
      return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    } catch (_) { return null; }
  }
  return req.headers['x-admin-secret']||req.headers['x-admin-key']||null;
}
function requireAdmin(req,res,next) {
  const key=readAdminSecret(req);
  if(!key||key!==ADMIN_SECRET) return res.status(401).json({ok:false,message:'غير مصرّح لك بالدخول كإدارة رسمية'});
  next();
}

// Every mutating idempotent route performs lookup, effect and completion in one SQL transaction.
async function idempotent(req, shopId, operation, work) {
  const body=req.body?.rental||req.body||{};
  const key=String(req.headers['idempotency-key']||body.operationId||req.body?.operationId||'').trim();
  if(!key) return Store.withTransaction(async repo=>work(repo,null));
  const requestHash=sha256(JSON.stringify(req.body||{}));
  return Store.withTransaction(async repo=>{
    const prior=await repo.getIdempotency(shopId,operation,key,{forUpdate:true});
    if(prior) {
      if(prior.request_hash!==requestHash) return {status:409,body:{ok:false,message:'تم استخدام مفتاح منع التكرار مع بيانات طلب مختلفة'}};
      if(prior.status==='completed') return {status:prior.response_status||200,body:prior.response_body||{ok:true}};
      return {status:409,body:{ok:false,message:'الطلب قيد المعالجة'}};
    }
    const inserted=await repo.insertIdempotencyInProgress(shopId,operation,key,requestHash);
    if(!inserted) return {status:409,body:{ok:false,message:'تعذر حجز مفتاح منع التكرار'}};
    const result=await work(repo,{key,requestHash});
    if(result.status>=200&&result.status<300) await repo.completeIdempotency(shopId,operation,key,requestHash,result.status,result.body);
    else await repo.deleteIdempotency(shopId,operation,key);
    return result;
  });
}
async function idempotentIncludingFailures(req, shopId, operation, work) {
  const body=req.body?.rental||req.body||{};
  const key=String(req.headers['idempotency-key']||body.operationId||req.body?.operationId||'').trim();
  if(!key)return Store.withTransaction(repo=>work(repo));
  const requestHash=sha256(JSON.stringify(req.body||{}));
  return Store.withTransaction(async repo=>{
    const prior=await repo.getIdempotency(shopId,operation,key,{forUpdate:true});
    if(prior){
      if(prior.request_hash!==requestHash)return{status:409,body:{ok:false,message:'تم استخدام مفتاح منع التكرار مع بيانات طلب مختلفة'}};
      if(prior.status==='completed')return{status:prior.response_status||200,body:prior.response_body||{ok:true}};
      return{status:409,body:{ok:false,message:'الطلب قيد المعالجة'}};
    }
    const inserted=await repo.insertIdempotencyInProgress(shopId,operation,key,requestHash);
    if(!inserted)return{status:409,body:{ok:false,message:'تعذر حجز مفتاح منع التكرار'}};
    const result=await work(repo);
    // Security counters mutate even when the HTTP result is a rejection; cache every result
    // so a retry after a lost response cannot count the same failed attempt twice.
    await repo.completeIdempotency(shopId,operation,key,requestHash,result.status||200,result.body||{ok:true});
    return result;
  });
}

function sendResult(res,result) { if(res.headersSent) return; res.status(result.status||200).json(result.body); }

app.get('/health',(req,res)=>res.json({ok:true,service:'central-license-server',status:'running'}));

async function adminOverview(repo) {
  const shops=[], licenses=[], recoveries=[]; let offset=0, page;
  do { page=await repo.listShops({limit:500,offset}); shops.push(...page); offset+=page.length; } while(page.length);
  offset=0; do { page=await repo.listAllLicenses({limit:1000,offset}); licenses.push(...page); offset+=page.length; } while(page.length);
  offset=0;
  try {
    do { page=await repo.listPendingRecoveries({limit:500,offset}); recoveries.push(...page); offset+=page.length; } while(page.length);
  } catch (err) {
    console.error('Admin overview: pending recovery requests could not be loaded; returning shops and licenses without recovery requests:', err.message);
  }
  const byShop=new Map(); for(const l of licenses){ const a=byShop.get(l.shop_id)||[]; a.push(licenseOut(l)); byShop.set(l.shop_id,a); }
  const output=shops.map(row=>{const s=shopOut(row);return {...s,expired:subscriptionStatus(s).expired,subscription:subscriptionStatus(s),licenses:byShop.get(s.shopId)||[]};});
  return {ok:true,totalSoldShops:shops.length,shops:output,pendingRecoveryRequests:recoveries.filter(x=>x.status==='pending_admin_code').map(recoveryOut)};
}
app.get(['/admin/shops','/api/admin/shops'],requireAdmin,asyncRoute(async(req,res)=>res.json(await Store.read(adminOverview))));
app.get(['/admin/overview','/api/admin/overview'],requireAdmin,asyncRoute(async(req,res)=>res.json(await Store.read(adminOverview))));

// Manual shop creation is disabled: a shop is created only when administration approves an owner's activation request.
app.post(['/admin/shops','/api/admin/shops'],requireAdmin,(req,res)=>res.status(410).json({ok:false,message:'إنشاء المحلات يتم عبر الموافقة على طلب تفعيل يحتوي اسم المحل الذي أدخله صاحبه.'}));

app.patch(['/admin/shops/:shopId/status','/api/admin/shops/:shopId/status'],requireAdmin,asyncRoute(async(req,res)=>{
  const shopId=req.params.shopId; if(typeof req.body.active!=='boolean') return res.status(400).json({ok:false,message:'قيمة active يجب أن تكون true أو false'});
  const result=await idempotent(req,shopId,'shop-status',async repo=>{const s=await repo.getShop(shopId);if(!s)return{status:404,body:{ok:false,message:'المحل غير موجود'}};const u=await repo.updateShop(shopId,{active:req.body.active,updatedAt:now()});return{status:200,body:{ok:true,shop:shopOut(u)}};});sendResult(res,result);
}));
// Renew exactly one role license. If a legacy shop lacks that role, create it under the same shop_id.
app.post(['/admin/shops/:shopId/licenses/:role/renew','/api/admin/shops/:shopId/licenses/:role/renew'],requireAdmin,asyncRoute(async(req,res)=>{
  const shopId=req.params.shopId, role=req.params.role;
  if(!['manager','worker'].includes(role)) return res.status(400).json({ok:false,message:'الدور غير صحيح'});
  const result=await Store.withTransaction(async repo=>{
    const shop=await repo.getShop(shopId); if(!shop)return{status:404,body:{ok:false,message:'المحل غير موجود'}};
    const licenses=await repo.listLicenses(shopId); let license=licenses.find(x=>x.role===role);
    const code=generateSixDigitCode(), patch={verificationCodeHash:sha256(code),active:true,updatedAt:now()};
    if(license){ license=await repo.updateLicense(shopId,license.id,patch); }
    else { license=await repo.insertLicense(shopId,{id:generateId('lic'),...patch,role,deviceId:null,createdAt:now(),activatedAt:null}); }
    if(!license)throw new Error('تعذر إنشاء أو تجديد ترخيص الدور');
    return{status:200,body:{ok:true,shopId,license:licenseOut(license),verificationCode:code,role}};
  });sendResult(res,result);
}));
app.patch(['/admin/shops/:shopId/licenses/:licenseId/unlink','/api/admin/shops/:shopId/licenses/:licenseId/unlink'],requireAdmin,asyncRoute(async(req,res)=>{
  const {shopId,licenseId}=req.params;
  const result=await idempotent(req,shopId,'license-unlink',async repo=>{
    const old=await repo.getLicense(shopId,licenseId);if(!old)return{status:404,body:{ok:false,message:'الترخيص غير موجود'}};
    const updated=await repo.updateLicense(shopId,licenseId,{deviceId:null,activatedAt:null,updatedAt:now()});
    return{status:200,body:{ok:true,license:licenseOut(updated),message:'تم فك ارتباط جهاز هذا الترخيص فقط'}};
  });sendResult(res,result);
}));

app.patch(['/admin/shops/:shopId/reset-device','/api/admin/shops/:shopId/reset-device'],requireAdmin,asyncRoute(async(req,res)=>{
  const shopId=req.params.shopId;const result=await idempotent(req,shopId,'reset-device',async repo=>{const s=await repo.getShop(shopId);if(!s)return{status:404,body:{ok:false,message:'المحل غير موجود'}};const ls=await repo.listLicenses(shopId);let count=0;for(const l of ls){if(l.device_id||l.activated_at)count++;await repo.updateLicense(shopId,l.id,{deviceId:null,activatedAt:null,updatedAt:now()});}return{status:200,body:{ok:true,shopId,resetCount:count,message:'تم فك ارتباط الأجهزة من تراخيص المحل'}};});sendResult(res,result);
}));
app.delete(['/admin/shops/:shopId','/api/admin/shops/:shopId'],requireAdmin,asyncRoute(async(req,res)=>{
  const result=await Store.withTransaction(async repo=>{const s=await repo.getShop(req.params.shopId);if(!s)return{status:200,body:{ok:true,alreadyDeleted:true,message:'المحل محذوف مسبقاً'}};if(String(req.body?.confirmShopName||'')!==String(s.shop_name))return{status:409,body:{ok:false,message:'اسم المحل للتأكيد غير مطابق'}};await repo.deleteShopCascade(req.params.shopId);return{status:200,body:{ok:true,message:'تم حذف المحل'}};});sendResult(res,result);
}));

app.delete(['/admin/shops/:shopId/data','/api/admin/shops/:shopId/data'],requireAdmin,asyncRoute(async(req,res)=>res.status(410).json({ok:false,disabled:true,message:'مسح البيانات التشغيلية معطل نهائياً عبر هذا المسار؛ لم يتم حذف أي بيانات.'})));

app.post(['/admin/licenses','/api/admin/licenses'],requireAdmin,asyncRoute(async(req,res)=>{
  const {shopId,role='worker'}=req.body||{};const result=await idempotent(req,shopId,'create-license',async repo=>{const sr=await repo.getShop(shopId);if(!sr)return{status:404,body:{ok:false,message:'المحل غير موجود'}};const shop=shopOut(sr),ls=await repo.listLicenses(shopId),bound=ls.filter(l=>l.active&&l.device_id).length;if(bound>=shop.maxDevices)return{status:400,body:{ok:false,message:'تم الوصول للحد الأقصى للأجهزة المسموحة لهذا المحل'}};const code=generateSixDigitCode(),r=await repo.insertLicense(shopId,{id:generateId('lic'),verificationCodeHash:sha256(code),role:role==='manager'?'manager':'worker',active:true,createdAt:now()});if(!r)throw new Error('تعذر إنشاء الترخيص');return{status:201,body:{ok:true,shopName:shop.shopName,shopId,verificationCode:code,role:r.role}};});sendResult(res,result);
}));
app.post(['/admin/shops/branding','/api/admin/shops/branding'],requireAdmin,asyncRoute(async(req,res)=>{
  const {shopId,shopName,logoData}=req.body||{};const result=await idempotent(req,shopId,'shop-branding',async repo=>{const r=await repo.getShop(shopId);if(!r)return{status:404,body:{ok:false,message:'المحل غير موجود'}};const p={updatedAt:now()};if(typeof shopName==='string'&&shopName.trim())p.shopName=shopName.trim();if(typeof logoData==='string')p.logoData=logoData.trim()||null;const updated=await repo.updateShop(shopId,p);const oldSettings=await repo.getSettings(shopId)||{branding:{},rules:{}};const branding={...(oldSettings.branding||{}),...(p.shopName?{shopName:p.shopName}:{}),...(typeof logoData==='string'?{logoBase64:logoData.trim()||''}:{})};await repo.putSettings(shopId,{branding,rules:oldSettings.rules||{}});return{status:200,body:{ok:true,shop:shopOut(updated)}};});sendResult(res,result);
}));
app.post(['/admin/subscriptions/set','/api/admin/subscriptions/set'],requireAdmin,asyncRoute(async(req,res)=>{
  const b=req.body||{},shopId=b.shopId;const result=await idempotent(req,shopId,'subscription-set',async repo=>{const r=await repo.getShop(shopId);if(!r)return{status:404,body:{ok:false,message:'المحل غير موجود'}};const old=shopOut(r),p={active:Boolean(b.active??true),updatedAt:now()};if(b.preserveExpiry!==true){const plan=['free','months','days'].includes(b.planType)?b.planType:'months';p.planType=plan;p.months=plan==='months'?Math.max(1,Number(b.months)||1):null;p.days=plan==='days'?Number(b.days):null;p.expiresAt=expiry({planType:plan,months:b.months,days:b.days});if(b.subscriptionPrice!=null)p.subscriptionPrice=plan==='free'?0:Math.max(0,Number(b.subscriptionPrice)||0);if(b.subscriptionCurrency)p.subscriptionCurrency=plan==='free'?null:normCurrency(b.subscriptionCurrency,old.subscriptionCurrency);}return{status:200,body:{ok:true,shop:shopOut(await repo.updateShop(shopId,p))}};});sendResult(res,result);
}));
app.post(['/admin/licenses/toggle','/api/admin/licenses/toggle'],requireAdmin,asyncRoute(async(req,res)=>{
  const b=req.body||{},code=String(b.code||'').trim(),hash=sha256(code);const license=await Store.read(r=>r.findLicenseByCodeHash(hash));if(!license)return res.status(404).json({ok:false,message:'كود التحقق غير موجود'});const result=await idempotent(req,license.shop_id,'license-toggle',async repo=>{const u=await repo.updateLicense(license.shop_id,license.id,{active:Boolean(b.active),updatedAt:now()});return{status:200,body:{ok:true,license:{...licenseOut(u),verificationCode:'••••'}}};});sendResult(res,result);
}));

app.post(['/admin/recovery/issue','/api/admin/recovery/issue'],requireAdmin,asyncRoute(async(req,res)=>{
  const {requestId,shopId}=req.body||{};const result=await Store.withTransaction(async repo=>{let r=await repo.getRecovery(requestId);if(!r)return{status:404,body:{ok:false,message:'طلب الاستعادة غير موجود'}};if(r.shop_id&&shopId&&r.shop_id!==shopId)return{status:409,body:{ok:false,message:'طلب الاستعادة مرتبط بمحل آخر'}};if(!r.shop_id&&shopId){if(!await repo.getShop(shopId))return{status:404,body:{ok:false,message:'المحل غير موجود'}};r=await repo.bindRecoveryShop(requestId,shopId)||await repo.getRecovery(requestId);}if(!r.shop_id)return{status:409,body:{ok:false,message:'طلب الاستعادة غير مرتبط بمحل'}};
    const key=String(req.headers['idempotency-key']||'').trim();if(key){const hash=sha256(JSON.stringify(req.body||{})),old=await repo.getIdempotency(r.shop_id,'recovery-issue',key,{forUpdate:true});if(old){if(old.request_hash!==hash)return{status:409,body:{ok:false,message:'مفتاح منع التكرار مستخدم مع بيانات مختلفة'}};return{status:old.response_status||200,body:old.response_body};}await repo.insertIdempotencyInProgress(r.shop_id,'recovery-issue',key,hash);}
    const code=generateSixDigitCode(),otpHash=sha256(code),updated=await repo.updateRecovery(requestId,{otpHash,status:'code_issued',issuedAt:now(),expiresAt:new Date(Date.now()+RECOVERY_CODE_TTL_MS)});const body={ok:true,requestId,status:updated.status,recoveryCode:code};if(key)await repo.completeIdempotency(r.shop_id,'recovery-issue',key,sha256(JSON.stringify(req.body||{})),200,body);return{status:200,body};});sendResult(res,result);
}));

app.post(['/auth/activate','/api/auth/activate'],asyncRoute(async(req,res)=>{
  // Diagnostic logging is intentionally limited to this endpoint. Never log request
  // bodies, activation codes, device identifiers, headers, or credentials.
  const diagnosticRequestId=crypto.randomUUID();
  const diagnosticStartedAt=Date.now();
  let diagnosticStage='request_received', diagnosticError=null;
  res.on('finish',()=>{
    const entry={event:'activation_diagnostic',requestId:diagnosticRequestId,time:new Date().toISOString(),stage:diagnosticStage,status:res.statusCode,durationMs:Date.now()-diagnosticStartedAt};
    if(diagnosticError){
      if(diagnosticError.code)entry.postgresCode=String(diagnosticError.code).slice(0,32);
      if(diagnosticError.table)entry.table=String(diagnosticError.table).slice(0,128);
      if(diagnosticError.column)entry.column=String(diagnosticError.column).slice(0,128);
    }
    console.info(JSON.stringify(entry));
  });
  try {
    diagnosticStage='validate_input';
    const {code,deviceId}=req.body||{};
    if(!code||!deviceId)return res.status(400).json({ok:false,message:'كود التحقق ومعرّف الجهاز مطلوبان'});
    diagnosticStage='lookup_license';
    const license=await Store.read(r=>r.findLicenseByCodeHash(sha256(String(code).trim())));
    if(!license||!license.active)return res.status(403).json({ok:false,message:'كود التحقق غير صحيح أو موقوف'});
    diagnosticStage='activation_transaction';
    const result=await idempotent(req,license.shop_id,'activate-device',async repo=>{
      diagnosticStage='load_license_and_shop';
      const initialLicense=await repo.getLicense(license.shop_id,license.id),s=shopOut(await repo.getShop(license.shop_id));
      if(!initialLicense||!initialLicense.active||!s||!s.active)return{status:403,body:{ok:false,message:'حساب المحل غير نشط'}};
      // Serialize activations for this shop + role so simultaneous code use
      // cannot leave two devices linked to the same role.
      diagnosticStage='lock_role_activation';
      await repo.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[`mustajer-role:${s.shopId}:${initialLicense.role}`]);
      const l=await repo.getLicense(license.shop_id,license.id);
      if(!l||!l.active||l.verification_code_hash!==sha256(String(code).trim()))return{status:403,body:{ok:false,message:'كود التحقق غير صحيح أو تم استبداله بكود أحدث'}};
      // A newly issued role code authorizes replacement: retain the old device
      // until this activation succeeds, then unlink every other device for this
      // same shop + role inside the same transaction before binding the new one.
      diagnosticStage='unlink_previous_role_devices';
      const roleLicenses=await repo.listLicenses(s.shopId);
      for(const previous of roleLicenses){
        if(previous.id!==l.id && previous.role===l.role && (previous.device_id||previous.activated_at)){
          await repo.updateLicense(s.shopId,previous.id,{deviceId:null,activatedAt:null,updatedAt:now()});
        }
      }
      diagnosticStage='update_license';
      const updated=(l.device_id===deviceId)?l:await repo.updateLicense(s.shopId,l.id,{deviceId,activatedAt:now(),updatedAt:now()});
      diagnosticStage='update_activation_requests';
      // Activation by a directly issued role code must work even when the optional
      // activation-request workflow has not been provisioned in this database.
      const activationRequestsTable=await repo.query("SELECT to_regclass('activation_requests') AS relation");
      if(activationRequestsTable.rows[0]?.relation){
        await repo.query("UPDATE activation_requests SET status='approved',license_id=$2,updated_at=now() WHERE device_id=$1 AND shop_id=$3 AND status IN ('pending','code_issued')",[deviceId,l.id,s.shopId]);
      } else {
        diagnosticStage='activation_requests_missing_skipped';
      }
      diagnosticStage='notify_shop';
      await notifyShop(repo,s.shopId,[l.role==='worker'?'manager':'worker'],`activation-approved:${l.id}`,'device_approved','تم اعتماد الجهاز','تم اعتماد جهاز جديد للمحل.','devices',{deviceId,role:l.role});
      diagnosticStage='build_response';
      const sub=subscriptionStatus(s);
      return{status:200,body:{ok:true,activated:true,shopId:s.shopId,shopName:s.shopName,logoData:s.logoData||null,planType:s.planType,expiresAt:s.expiresAt,subscription:sub,settlementOnly:!sub.active,role:l.role,deviceId:updated.device_id||deviceId}};
    });
    diagnosticStage='send_response';
    sendResult(res,result);
  } catch(error) {
    diagnosticError=error;
    diagnosticStage=`error:${diagnosticStage}`;
    throw error;
  }
}));
app.post(['/auth/verify-device','/api/auth/verify-device'],asyncRoute(async(req,res)=>{
  const {deviceId,shopId}=req.body||{};
  const requestedRole=String(req.body?.role||'').trim();
  if(!deviceId)return res.status(400).json({ok:false,valid:false,message:'معرف الجهاز مطلوب'});
  if(requestedRole && !['manager','worker'].includes(requestedRole))return res.status(400).json({ok:false,valid:false,message:'دور الجهاز غير صحيح'});
  const license=await Store.read(async repo=>{
    if(req.body?.licenseId){
      const exact=await repo.findLicenseByDeviceAndId(deviceId,String(req.body.licenseId));
      if(exact && (!shopId||exact.shop_id===shopId) && (!requestedRole||exact.role===requestedRole))return exact;
      return null;
    }
    const roles=requestedRole?[requestedRole]:['manager','worker'];
    for(const role of roles){
      const matches=await repo.findLicensesByDeviceRole(deviceId,role);
      const found=matches.find(x=>!shopId||x.shop_id===shopId);
      if(found)return found;
    }
    return null;
  });
  if(!license)return res.status(403).json({ok:false,valid:false,code:'DEVICE_REVOKED',message:'الجهاز غير مرتبط بترخيص مفعّل لهذا الدور'});
  if(!license.active)return res.status(403).json({ok:false,valid:false,code:'DEVICE_REVOKED',message:'تم إيقاف ترخيص هذا الجهاز'});
  const shop=shopOut(await Store.read(repo=>repo.getShop(license.shop_id)));
  if(!shop||!shop.active)return res.status(403).json({ok:false,valid:false,code:'SHOP_INACTIVE',message:'المحل موقوف حالياً؛ تواصل مع الإدارة الرسمية'});
  const sub=subscriptionStatus(shop);
  res.json({ok:true,valid:true,shopId:shop.shopId,shopName:shop.shopName,logoData:shop.logoData||null,planType:shop.planType,expiresAt:shop.expiresAt,subscription:sub,settlementOnly:!sub.active,role:license.role});
}));

app.post(['/auth/forgot-password/request','/api/auth/forgot-password/request'],asyncRoute(async(req,res)=>{
  const b=req.body||{},deviceId=String(b.deviceId||'').trim(),role=b.role==='worker'?'worker':'manager';if(!deviceId)return res.status(400).json({ok:false,message:'معرّف الجهاز مطلوب'});
  const key=String(req.headers['idempotency-key']||'').trim();const requestId=key?Store.deterministicRecoveryRequestId(key,deviceId,role):generateId('rec');
  const matches=await Store.read(r=>r.findLicensesByDeviceRole(deviceId,role));const resolved=b.shopId||((new Set(matches.map(x=>x.shop_id))).size===1?matches[0].shop_id:null);
  const result=await Store.withTransaction(async repo=>{const row={requestId,shopId:resolved||null,deviceId,role,status:'pending_admin_code',createdAt:now()};const inserted=await repo.insertRecovery(row);if(!inserted){const existing=await repo.getRecovery(requestId);if(existing&&existing.device_id===deviceId&&existing.role===role&&existing.shop_id===(resolved||null))return{status:201,body:{ok:true,requestId,status:existing.status,message:'تم إرسال طلب الاستعادة للإدارة الرسمية بانتظار إصدار الرمز الجديد'}};return{status:409,body:{ok:false,message:'مفتاح منع التكرار مستخدم مع بيانات مختلفة'}};}if(resolved){const hash=sha256(JSON.stringify(b));await repo.insertIdempotencyInProgress(resolved,'recovery-request',key||requestId,hash);await repo.completeIdempotency(resolved,'recovery-request',key||requestId,hash,201,{ok:true,requestId,status:'pending_admin_code',message:'تم إرسال طلب الاستعادة للإدارة الرسمية بانتظار إصدار الرمز الجديد'});}return{status:201,body:{ok:true,requestId,status:'pending_admin_code',message:'تم إرسال طلب الاستعادة للإدارة الرسمية بانتظار إصدار الرمز الجديد'}};});sendResult(res,result);
}));
app.post(['/auth/forgot-password/verify','/api/auth/forgot-password/verify'],asyncRoute(async(req,res)=>{
  const {requestId,recoveryCode,deviceId}=req.body||{};const recovery=await Store.read(repo=>repo.getRecovery(requestId));if(!recovery)return res.status(404).json({ok:false,message:'طلب الاستعادة غير موجود'});const work=async repo=>{const r=await repo.getRecovery(requestId);if(!r)return{status:404,body:{ok:false,message:'طلب الاستعادة غير موجود'}};if(Number(r.failed_attempts||0)>=5)return{status:423,body:{ok:false,locked:true,message:'تم قفل طلب الاستعادة بعد خمس محاولات فاشلة'}};if(r.status!=='code_issued')return{status:400,body:{ok:false,message:'لم يتم إصدار رمز استعادة لهذا الطلب بعد'}};if(r.expires_at&&new Date(r.expires_at).getTime()<=Date.now()){await repo.updateRecovery(requestId,{status:'expired'});return{status:410,body:{ok:false,message:'انتهت صلاحية رمز الاستعادة؛ اطلب إصدار رمز جديد'}};}if(r.device_id!==deviceId||r.otp_hash!==sha256(String(recoveryCode||'').trim())){const failed=await repo.recordRecoveryFailure(requestId);if(Number(failed?.failed_attempts||0)>=5)return{status:423,body:{ok:false,locked:true,message:'تم قفل طلب الاستعادة بعد خمس محاولات فاشلة'}};return{status:403,body:{ok:false,message:'رمز الاستعادة أو بيانات الجهاز غير صحيحة',failedAttempts:Number(failed?.failed_attempts||0),remainingAttempts:Math.max(0,5-Number(failed?.failed_attempts||0))}};}await repo.updateRecovery(requestId,{status:'verified',verifiedAt:now()});return{status:200,body:{ok:true,verified:true,message:'تم التحقق بنجاح، يمكنك الآن تعيين كلمة مرور/قفل جديد'}};};const result=recovery.shop_id?await idempotentIncludingFailures(req,recovery.shop_id,'recovery-verify',work):await Store.withTransaction(work);sendResult(res,result);
}));

// Shop authentication loads only the requested shop and its device license.
async function authenticateShop(req,res,next){try{let shopId=String(req.params.shopId||'').trim();const deviceId=String(req.headers['x-device-id']||'').trim();if(!deviceId)return res.status(401).json({ok:false,message:'معرف الجهاز x-device-id مطلوب'});let result;if(!shopId){const matches=await Store.read(async repo=>{let shops=[],offset=0,page;do{page=await repo.listShops({limit:500,offset});shops.push(...page);offset+=page.length;}while(page.length);const found=[];for(const raw of shops){const shop=shopOut(raw),licenses=await repo.listLicenses(shop.shopId);for(const license of licenses){if(license.device_id===deviceId&&license.active&&shop.active)found.push({shop,license});}}return found;});if(matches.length!==1)return res.status(matches.length?403:403).json({ok:false,message:matches.length?'هذا الجهاز مرتبط بأكثر من محل؛ تعذر تحديد ترخيص الإشعارات':'هذا الجهاز غير مرتبط بترخيص مفعّل لأي محل'});result={shop:matches[0].shop,licenses:[matches[0].license]};shopId=result.shop.shopId;}else{result=await Store.read(async repo=>({shop:shopOut(await repo.getShop(shopId)),licenses:await repo.listLicenses(shopId)}));}const license=result.licenses.find(x=>x.device_id===deviceId&&x.active);if(!result.shop||!result.shop.active)return res.status(403).json({ok:false,message:'المحل غير موجود أو موقوف'});if(!license)return res.status(403).json({ok:false,message:'هذا الجهاز غير مرتبط بترخيص مفعّل لهذا المحل'});req.shop=result.shop;req.shopLicense=license;req.subscriptionStatus=subscriptionStatus(result.shop);req.settlementOnly=!req.subscriptionStatus.active;next();}catch(e){next(e);}}
function requireActiveSubscription(req,res,next){if(req.settlementOnly)return res.status(403).json({ok:false,message:req.subscriptionStatus.expired?'انتهت مدة اشتراك المحل - يمكنك فقط تسوية الحسابات القديمة':'اشتراك المحل غير نشط - يمكنك فقط تسوية الحسابات القديمة',subscription:req.subscriptionStatus,settlementOnly:true});next();}
const shopAuth=[authenticateShop];

app.post('/api/shop/:shopId/pin-recovery/verify',...shopAuth,asyncRoute(async(req,res)=>{
  const shopId=req.shop.shopId, recoveryCode=String(req.body?.recoveryCode||'').trim();
  const result=await idempotentIncludingFailures(req,shopId,'pin-recovery-verify',async repo=>{
    const c=await repo.getSecurityCredentials(shopId);
    if(!c?.worker_pin_recovery_hash||!c?.worker_pin_recovery_salt)return{status:404,body:{ok:false,message:'لم يضبط المدير رمز استعادة لهذا المحل بعد.'}};
    if(c.recovery_expires_at&&new Date(c.recovery_expires_at).getTime()<=Date.now())return{status:410,body:{ok:false,message:'انتهت صلاحية رمز استعادة المدير.'}};
    if(c.locked_until&&new Date(c.locked_until).getTime()>Date.now())return{status:423,body:{ok:false,locked:true,message:'تم قفل استعادة الرقم السري مؤقتاً بعد خمس محاولات فاشلة.'}};
    if(Number(c.failed_attempts||0)>=5){await repo.resetPinFailures(shopId);}
    const actual=crypto.pbkdf2Sync(recoveryCode,c.worker_pin_recovery_salt,150000,32,'sha256').toString('hex');
    if(!recoveryCode||actual!==c.worker_pin_recovery_hash){
      const failed=await repo.recordPinFailure(shopId,{maxAttempts:5,lockDurationMs:15*60*1000});
      const count=Number(failed?.failed_attempts||0);
      return count>=5?{status:423,body:{ok:false,locked:true,failedAttempts:count,message:'تم قفل استعادة الرقم السري بعد خمس محاولات فاشلة لمدة 15 دقيقة.'}}:{status:403,body:{ok:false,failedAttempts:count,remainingAttempts:5-count,message:'رمز استعادة المدير غير صحيح.'}};
    }
    await repo.resetPinFailures(shopId);
    return{status:200,body:{ok:true,verified:true,message:'تم التحقق من رمز الاستعادة.'}};
  });sendResult(res,result);
}));

async function recordManagerRentalActor(repo, req, rentalId, action, payload={}) {
  if(req.shopLicense?.role!=='manager') return null;
  const actorName=safeText(payload.managerActorName||payload.managerName||'',120);
  if(!actorName) throw Object.assign(new Error('اسم المدير مطلوب لتوثيق العملية بشكل مستقل.'),{status:400});
  const operationId=String(payload.operationId||req.body?.operationId||req.headers['idempotency-key']||`${action}:${rentalId}`);
  const result=await repo.query(`INSERT INTO public.rental_manager_actor_audit(shop_id,rental_id,event_type,actor_role,actor_name,device_id,operation_id,metadata)
    VALUES($1,$2,$3,'manager',$4,$5,$6,$7::jsonb) ON CONFLICT(shop_id,operation_id,event_type) DO NOTHING RETURNING audit_id,occurred_at`,
    [req.shop.shopId,rentalId,action,actorName,req.shopLicense.device_id,operationId,JSON.stringify({source:'manager-app'})]);
  return result.rows[0]||null;
}

app.get('/api/shop/:shopId/bootstrap',...shopAuth,asyncRoute(async(req,res)=>{const data=await Store.read(async repo=>({settings:await repo.getSettings(req.shop.shopId),credentials:await repo.getSecurityCredentials(req.shop.shopId),inventory:await repo.listInventory(req.shop.shopId),rentals:await repo.listRentals(req.shop.shopId),movements:await listShopMovements(repo,req.shop.shopId),maintenance:await repo.listMaintenanceReports(req.shop.shopId),withdrawals:await repo.listWithdrawals(req.shop.shopId),shifts:await repo.listShifts(req.shop.shopId,{deviceId:req.shopLicense.device_id})}));data.maintenanceJobs=(await Store.listMaintenanceJobs(req.shop.shopId)).rows;const settings=data.settings||{branding:{},rules:{}};const halfDayMap=settings.rules?.inventoryHalfDayByItem||{};const branding={shopName:req.shop.shopName,logoBase64:req.shop.logoData||null,...settings.branding};const byRental=new Map();for(const m of data.movements){const a=byRental.get(m.rental_id)||[];a.push(movementOut(m));byRental.set(m.rental_id,a);}const actorRows=await Store.read(repo=>repo.query('SELECT rental_id,event_type,actor_name,occurred_at FROM public.rental_manager_actor_audit WHERE shop_id=$1 ORDER BY occurred_at',[req.shop.shopId]));const actorMap=new Map();for(const a of actorRows.rows){const x=actorMap.get(a.rental_id)||{};if(a.event_type==='create')x.managerCreatedBy=a.actor_name;if(a.event_type==='close')x.managerClosedBy=a.actor_name;actorMap.set(a.rental_id,x);}const rentals=data.rentals.map(r=>({...rentalOut(r,byRental.get(r.id)||[]),...(actorMap.get(r.id)||{})}));res.json({ok:true,shopId:req.shop.shopId,subscription:{...req.subscriptionStatus,settlementOnly:req.settlementOnly,planType:req.shop.planType,expiresAt:req.shop.expiresAt||null},branding,rules:publicRules(settings.rules,data.credentials),inventory:data.inventory.map(item=>inventoryOut(item,halfDayMap)),rentals,maintenanceReports:data.maintenance.map(maintenanceOut),maintenanceJobs:data.maintenanceJobs.map(x=>({...x,repairCost:Number(x.repair_cost),outAt:iso(x.out_at),repairedAt:iso(x.repaired_at)})),withdrawals:data.withdrawals.map(withdrawalOut),shifts:data.shifts.map(shiftOut)});}));
app.get('/api/shop/:shopId/rentals',...shopAuth,asyncRoute(async(req,res)=>{const data=await Store.read(async repo=>({rows:await repo.listRentals(req.shop.shopId),movements:await listShopMovements(repo,req.shop.shopId)}));const month=String(req.query.month||''),q=String(req.query.customer||'').toLocaleLowerCase(),status=String(req.query.status||'');const byRental=new Map();for(const m of data.movements){const a=byRental.get(m.rental_id)||[];a.push(movementOut(m));byRental.set(m.rental_id,a);}const rentals=data.rows.filter(r=>(!month||String(r.created_at).slice(0,7)===month)&&(!q||String(r.customer||'').toLocaleLowerCase().includes(q))&&(!status||r.status===status)).map(r=>rentalOut(r,byRental.get(r.id)||[]));res.json({ok:true,shopId:req.shop.shopId,subscription:{...req.subscriptionStatus,settlementOnly:req.settlementOnly},rentals});}));
app.put('/api/shop/:shopId/inventory',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{if(!Array.isArray(req.body.items))return res.status(400).json({ok:false,message:'قائمة items مطلوبة'});const result=await idempotent(req,req.shop.shopId,'inventory-replace',async repo=>{const prior=await repo.listInventory(req.shop.shopId),settingsBefore=await repo.getSettings(req.shop.shopId),halfDayBefore=settingsBefore?.rules?.inventoryHalfDayByItem||{},priorIds=new Set(prior.map(x=>String(x.id))),incoming=req.body.items.map((x,i)=>({id:String(x.id||x.itemId||`item_${i+1}`),name:String(x.name||x.itemName||'').trim(),quantity:Math.max(0,Number(x.quantity??x.qty??x.total)||0),available:Math.max(0,Math.min(Math.max(0,Number(x.quantity??x.qty??x.total)||0),Number(x.available??x.quantity??x.qty??x.total)||0)),price:Math.max(0,Number(x.price??x.dailyPrice)||0),minimumPrice:Math.max(0,Number(req.shopLicense.role==='manager'?(x.minimumPrice??x.minimum_price??(prior.find(old=>String(old.id)===String(x.id||x.itemId||`item_${i+1}`))?.minimum_price??0)):(prior.find(old=>String(old.id)===String(x.id||x.itemId||`item_${i+1}`))?.minimum_price??0))||0)}));const missingPolicy=incoming.find(item=>!priorIds.has(String(item.id))&&!Object.prototype.hasOwnProperty.call(halfDayBefore,String(item.id)));if(missingPolicy)return{status:400,body:{ok:false,code:'HALF_DAY_POLICY_REQUIRED',message:'يجب اختيار سياسة نصف اليوم للمعدة الجديدة وحفظها قبل إضافة المعدة.'}};for(const item of incoming)await repo.upsertInventoryItem(req.shop.shopId,item);for(const old of prior)if(!incoming.some(x=>x.id===old.id))await repo.deleteInventoryItem(req.shop.shopId,old.id);const settings=await repo.getSettings(req.shop.shopId);const halfDayMap=settings?.rules?.inventoryHalfDayByItem||{};const items=(await repo.listInventory(req.shop.shopId)).map(item=>inventoryOut(item,halfDayMap));if(req.shopLicense.role==='manager')await notifyShop(repo,req.shop.shopId,['worker'],`inventory:${sha256(JSON.stringify(items))}`,'inventory_changed','تم تحديث المعدات','أضاف المدير أو عدّل بيانات المعدات في المخزن.','inventory',{count:items.length});return{status:200,body:{ok:true,shopId:req.shop.shopId,items,inventory:items}};});sendResult(res,result);}));
app.post('/api/shop/:shopId/rentals',...shopAuth,asyncRoute(async(req,res)=>{const p=req.body.rental||req.body,action=String(p.action||req.body.action||'create').toLowerCase(),shopId=req.shop.shopId;if(req.settlementOnly&&action!=='close'&&!(req.shopLicense.role==='manager'&&action==='update'&&p.managerDateTimeEdit===true))return res.status(403).json({ok:false,message:'انتهت مدة اشتراك المحل - يمكنك فقط إغلاق حسابات الزبائن القديمة، ولا يمكنك فتح إيجار جديد',subscription:req.subscriptionStatus,settlementOnly:true});if(!['create','close','update','account','return','settle'].includes(action))return res.status(400).json({ok:false,message:'نوع العملية غير صحيح'});const rentalId=String(p.rentalId||p.id||'').trim();const result=await idempotent(req,shopId,`rental-${action}`,async repo=>{if(action==='create'){const requiredCustomer=String(p.customer??p.clientName??p.customerName??'').trim();if(!requiredCustomer)return{status:400,body:{ok:false,message:'اسم المستأجر إلزامي ولا يمكن تسجيل الإيجار بدونه'}};}if(action==='account'&&req.shopLicense.role==='manager'){
      if(!rentalId)return{status:400,body:{ok:false,message:'معرف الإيجار مطلوب لإقفال الحساب'}};
      const old=await repo.getRental(shopId,rentalId);if(!old)return{status:404,body:{ok:false,message:'الإيجار غير موجود'}};
      const actor=safeText(p.managerActorName||'',120);if(!actor)return{status:400,body:{ok:false,message:'اسم المدير مطلوب لتوثيق إقفال الحساب'}};
      const movements=await repo.listWalletMovements(shopId,rentalId),gross=Number(old.gross_amount??old.amount)||0,discount=Number(old.discount_total)||0;
      const paid=movements.length?(movements.some(m=>m.type==='advance')?movements.reduce((a,m)=>a+Number(m.amount||0),0):Number(old.deposit_amount||0)+movements.reduce((a,m)=>a+Number(m.amount||0),0)):Number(old.deposit_amount||0);
      const remaining=Math.max(0,gross-discount-paid);if(remaining>0.0001)return{status:409,body:{ok:false,message:`لا يمكن اعتماد الحساب؛ المتبقي ${remaining} ${old.currency||''}. سجّل التحصيل أولاً من مسار مالي معتمد.` ,remainingAmount:remaining}};
      const saved=await repo.upsertRental(shopId,{...rentalOut(old,movements.map(movementOut)),id:old.id,accountStatus:'محاسب',accountedAt:now(),accountedBy:actor,updatedAt:now()});
      await recordManagerRentalActor(repo,req,rentalId,'account',p);
      await notifyShop(repo,shopId,['manager','worker'],`manager-account:${rentalId}:${p.operationId||req.headers['idempotency-key']||now().getTime()}`,'rental_account_manager','إقفال حساب بواسطة المدير',`اعتمد ${actor} حساب الإيجار ${rentalId}.`,'rentals',{rentalId,actor,actorRole:'manager'});
      return{status:200,body:{ok:true,rental:rentalOut(saved,movements.map(movementOut)),inventory:(await repo.listInventory(shopId)).map(inventoryOut)}};
    }if(action==='close'){if(req.shopLicense.role==='worker'){const closeSettings=await repo.getSettings(shopId),closeRules=closeSettings?.rules||{};if(closeRules.allowCloseRental===false)return{status:403,body:{ok:false,message:'المدير لا يسمح للعامل بإقفال الإيجار.'}};}if(!rentalId)return{status:400,body:{ok:false,message:'معرف الإيجار مطلوب للإغلاق'}};const old=await repo.getRental(shopId,rentalId);if(!old)return{status:404,body:{ok:false,message:'الإيجار غير موجود'}};if(old.status!=='closed'){const serverReceivedAt=now();const deviceReturnedAt=p.returnedAt||serverReceivedAt;const returnedDate=new Date(deviceReturnedAt);if(!Number.isFinite(returnedDate.getTime()))return{status:400,body:{ok:false,message:'وقت رجوع الجهاز غير صحيح'}};const dueDate=String(old.end_date||p.endDate||adenNextDate(adenParts(serverReceivedAt).date));const graceInstant=new Date(`${dueDate}T07:00:00+03:00`);const lateDays=returnedDate>graceInstant?Math.ceil((returnedDate.getTime()-graceInstant.getTime())/86400000):0;const item=await repo.getInventoryItem(shopId,old.item_id);if(item)await repo.upsertInventoryItem(shopId,{id:item.id,name:item.name,quantity:item.quantity,available:Math.min(item.quantity,item.available+old.quantity),price:item.price,minimumPrice:item.minimum_price??0});const oldView=rentalOut(old);const extraAmount=lateDays*Math.max(0,Number(old.unit_price)||0)*Math.max(1,Number(old.quantity)||1);await repo.upsertRental(shopId,{...oldView,id:old.id,status:'closed',duration:Number(old.duration||0)+lateDays,amount:Number(old.amount||0)+extraAmount,grossAmount:Number(old.gross_amount||old.amount||0)+extraAmount,equipmentReturned:true,returnedAt:deviceReturnedAt,returnedBy:p.closedBy||p.workerName||null,returnInventoryApplied:true,closedAt:serverReceivedAt,invoiceNumber:old.invoice_number});}const closedRental=await repo.getRental(shopId,rentalId);await recordManagerRentalActor(repo,req,rentalId,'close',p);const inv=(await repo.listInventory(shopId)).map(inventoryOut);return{status:200,body:{ok:true,rental:rentalOut(closedRental),inventory:inv}};}
    const id=String(p.id||p.rentalId||generateId('rental')),itemId=String(p.itemId||''),quantity=Math.max(1,Number(p.quantity??p.qty)||1);if(!itemId)return{status:400,body:{ok:false,message:'معرف المعدة itemId مطلوب'}};const existing=await repo.getRental(shopId,id);if(action==='create'&&existing)return{status:200,body:{ok:true,rental:rentalOut(existing),inventory:(await repo.listInventory(shopId)).map(inventoryOut),duplicate:true}};
    if(action==='update'&&existing&&req.shopLicense.role==='worker'){
      const editSettings=await repo.getSettings(shopId),editRules=editSettings?.rules||{};
      const oldStartDate=String(existing.start_date||'').slice(0,10),oldStartTime=String(existing.start_time||'').slice(0,5);
      const oldEndDate=String(existing.end_date||'').slice(0,10),oldEndTime=String(existing.end_time||'').slice(0,5);
      const startChanged=(p.startDate!==undefined&&String(p.startDate)!==oldStartDate)||(p.startTime!==undefined&&String(p.startTime).slice(0,5)!==oldStartTime);
      const endChanged=(p.endDate!==undefined&&String(p.endDate)!==oldEndDate)||(p.endTime!==undefined&&String(p.endTime).slice(0,5)!==oldEndTime);
      if(startChanged||endChanged){
        const adenHour=Number(adenParts(now()).time.slice(0,2));
        if(adenHour>=8)return{status:403,body:{ok:false,code:'WORKER_DATETIME_WINDOW_EXPIRED',message:'انتهت صلاحية تعديل وقت الاستلام أو التسليم للعامل عند الساعة 8 صباحاً. التعديل متاح للمدير فقط.'}};
        if(startChanged&&editRules.allowWorkerEditStartDateTime!==true)return{status:403,body:{ok:false,message:'المدير لم يسمح للعامل بتعديل وقت الاستلام.'}};
        if(endChanged&&editRules.allowWorkerEditEndDateTime!==true)return{status:403,body:{ok:false,message:'المدير لم يسمح للعامل بتعديل وقت التسليم.'}};
      }
    }
    if(action==='update'&&p.managerDateTimeEdit===true){
      if(req.shopLicense.role!=='manager')return{status:403,body:{ok:false,message:'تعديل تاريخ ووقت الإيجار متاح للمدير فقط'}};
      if(!existing)return{status:404,body:{ok:false,message:'الإيجار غير موجود'}};
      const validDate=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''))&&!Number.isNaN(Date.parse(`${v}T12:00:00Z`));
      const validTime=v=>/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v||''));
      const oldView=rentalOut(existing),startDate=String(p.startDate||''),startTime=String(p.startTime||''),endDate=String(p.endDate||''),endTime=String(p.endTime||'');
      if(!validDate(startDate)||!validDate(endDate)||!validTime(startTime)||!validTime(endTime))return{status:400,body:{ok:false,message:'تاريخ أو وقت الاستلام/التسليم غير صحيح'}};
      if(new Date(`${endDate}T${endTime}:00+03:00`)<=new Date(`${startDate}T${startTime}:00+03:00`))return{status:400,body:{ok:false,message:'يجب أن يكون التسليم بعد الاستلام، والمدة لا يمكن أن تكون صفراً'}};
      const start=new Date(`${startDate}T${startTime}:00+03:00`),end=new Date(`${endDate}T${endTime}:00+03:00`),calendarStart=new Date(`${startDate}T12:00:00Z`),calendarEnd=new Date(`${endDate}T12:00:00Z`),gap=Math.floor((calendarEnd-calendarStart)/86400000),baseDuration=existing.billing_mode==='24h'?Math.max(1,Math.ceil((end-start)/86400000)):Math.max(1,gap+(endTime>'07:00'?1:0)),duration=Math.max(0.5,baseDuration+Number(existing.half_day_adjustment||0));
      const unitPrice=Math.max(0,Number(existing.unit_price)||0),qty=Math.max(1,Number(existing.quantity)||1),gross=unitPrice*duration*qty;
      const changedAt=now().toISOString(),actor=safeText(p.managerName||'مدير المحل',120);
      const saved=await repo.upsertRental(shopId,{...oldView,id,startDate,startTime,endDate,endTime,duration,grossAmount:gross,grossTotal:gross,updatedAt:changedAt});await recordManagerRentalActor(repo,req,id,'update',p);
      const newView=rentalOut(await repo.getRental(shopId,id));
      await notifyShop(repo,shopId,['manager','worker'],`manager-rental-datetime:${id}:${changedAt}`,'rental_datetime_manager_edit','تعديل المدير تاريخ ووقت الإيجار',`عدّل ${actor} تاريخ ووقت الإيجار ${id}.`,'rentals',{rentalId:id,actor,actorRole:'manager',changedAt,fields:['startDate','startTime','endDate','endTime'],old:{startDate:oldView.startDate,startTime:oldView.startTime,endDate:oldView.endDate,endTime:oldView.endTime,duration:oldView.duration,grossTotal:oldView.grossTotal},new:{startDate:newView.startDate,startTime:newView.startTime,endDate:newView.endDate,endTime:newView.endTime,duration:newView.duration,grossTotal:newView.grossTotal}});
      return{status:200,body:{ok:true,rental:newView,inventory:(await repo.listInventory(shopId)).map(inventoryOut)}};
    }
    const item=await repo.getInventoryItem(shopId,itemId);if(!item)return{status:404,body:{ok:false,message:'المعدة غير موجودة في المخزون'}};if(action==='create'&&req.shopLicense.role==='worker'){const requestedPrice=Number(p.unitPrice??p.dailyPrice??p.priceAtRental??item.price),minimumPrice=Math.max(0,Number(item.minimum_price)||0);if(!Number.isFinite(requestedPrice)||requestedPrice<minimumPrice)return{status:403,body:{ok:false,code:'WORKER_MINIMUM_PRICE',message:'غير مسموح لك بالإدخال: السعر أقل من الحد الأدنى المحدد للمعدة.',minimumPrice}};p.unitPrice=requestedPrice;p.dailyPrice=requestedPrice;}let dateTimeAudit=null;
    if(action==='create'){
      const settings=await repo.getSettings(shopId),rules=settings?.rules||{};
      if(req.shopLicense.role==='worker'){
        const serverStart=adenParts(now()),serverEnd={date:adenNextDate(serverStart.date),time:'07:00'};
        const validDate=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''))&&!Number.isNaN(Date.parse(`${v}T12:00:00Z`));
        const validTime=v=>/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v||''));
        const requestedStart={date:String(p.startDate||''),time:String(p.startTime||'')},requestedEnd={date:String(p.endDate||''),time:String(p.endTime||'')};
        const startChanged=requestedStart.date!==serverStart.date||requestedStart.time!==serverStart.time;
        const endChanged=requestedEnd.date!==serverEnd.date||requestedEnd.time!==serverEnd.time;
        const adenHour=Number(adenParts(now()).time.slice(0,2));
        if(adenHour>=8&&((startChanged&&rules.allowWorkerEditStartDateTime===true)||(endChanged&&rules.allowWorkerEditEndDateTime===true))){
          return{status:403,body:{ok:false,code:'WORKER_DATETIME_WINDOW_EXPIRED',message:'انتهت صلاحية تعديل وقت الاستلام أو التسليم للعامل عند الساعة 8 صباحاً. التعديل متاح للمدير فقط.'}};
        }
        if(startChanged&&rules.allowWorkerEditStartDateTime!==true){p.startDate=serverStart.date;p.startTime=serverStart.time;}
        else if(startChanged&&(!validDate(requestedStart.date)||!validTime(requestedStart.time)))return{status:400,body:{ok:false,message:'تاريخ أو وقت الاستلام غير صحيح'}};
        if(endChanged&&rules.allowWorkerEditEndDateTime!==true){p.endDate=serverEnd.date;p.endTime=serverEnd.time;}
        else if(endChanged&&(!validDate(requestedEnd.date)||!validTime(requestedEnd.time)))return{status:400,body:{ok:false,message:'تاريخ أو وقت التسليم غير صحيح'}};
        if((startChanged&&rules.allowWorkerEditStartDateTime===true)||(endChanged&&rules.allowWorkerEditEndDateTime===true))dateTimeAudit={workerName:safeText(p.workerName||'',120)||'عامل غير محدد',changedAt:now().toISOString(),start:startChanged&&rules.allowWorkerEditStartDateTime===true?{original:serverStart,changed:requestedStart}:null,end:endChanged&&rules.allowWorkerEditEndDateTime===true?{original:serverEnd,changed:requestedEnd}:null};
      }}
      if(action==='create'){
        const validDate=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''))&&!Number.isNaN(Date.parse(`${v}T12:00:00Z`));
        const validTime=v=>/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v||''));
        if(!validDate(p.startDate)||!validDate(p.endDate)||!validTime(p.startTime)||!validTime(p.endTime))return{status:400,body:{ok:false,message:'تاريخ أو وقت الاستلام/التسليم غير صحيح'}};
        const start=new Date(`${p.startDate}T${p.startTime}:00+03:00`),end=new Date(`${p.endDate}T${p.endTime}:00+03:00`);
        if(end<=start)return{status:400,body:{ok:false,message:'يجب أن يكون التسليم بعد الاستلام'}};
        const gap=Math.floor((Date.parse(`${p.endDate}T12:00:00Z`)-Date.parse(`${p.startDate}T12:00:00Z`))/86400000);
        const base=p.billingMode==='24h'?Math.max(1,Math.ceil((end-start)/86400000)):Math.max(1,gap+(String(p.endTime)>'07:00'?1:0));
        p.duration=Math.max(0.5,base+Number(p.halfDayAdjustment||0));
      }
      const halfDay=evaluateHalfDayPolicy(rules,itemId,p.duration??p.days??1,p.halfDayAdjustment);
      if(action==='create'&&item.available<quantity)return{status:400,body:{ok:false,message:'الكمية المتاحة غير كافية'}};const movements=Array.isArray(p.walletMovements)?p.walletMovements:[],operationShiftId=String(p.operationShiftId||p.shiftId||'').trim(),preparedMovements=[];for(const m of movements){if(!m||!m.id)continue;const shiftId=String(m.shiftId||operationShiftId).trim();if(!shiftId)return{status:409,body:{ok:false,message:'لا يمكن حفظ حركة المحفظة دون وردية مرتبطة'}};const shift=await repo.getShift(shopId,shiftId);if(!shift)return{status:409,body:{ok:false,message:'الوردية المرتبطة بحركة المحفظة غير موجودة في هذا المحل'}};preparedMovements.push({source:m,shiftId});}const allocated=action==='create'?await repo.allocateInvoiceNumber(shopId):(existing?.invoice_number||p.invoiceNumber);const customer=String(p.customer??p.clientName??p.customerName??existing?.customer??'');const amount=Math.max(0,Number(p.amount??p.advanceAmount??p.grossTotal??existing?.amount)||0);const rental={...p,id,itemId,itemName:String(p.itemName??p.equipmentName??existing?.item_name??item.name),quantity,customer,amount,status:p.status||existing?.status||'active',createdAt:p.createdAt||existing?.created_at||now(),invoiceNumber:allocated};if(action==='create')await repo.upsertInventoryItem(shopId,{id:item.id,name:item.name,quantity:item.quantity,available:item.available-quantity,price:item.price,minimumPrice:item.minimum_price??0});await repo.upsertRental(shopId,rental);for(const entry of preparedMovements){const m=entry.source;await repo.upsertWalletMovement(shopId,{id:String(m.id),rentalId:id,amount:Number(m.amount)||0,currency:normCurrency(m.currency),type:m.type==='settlement'?'settlement':'advance',workerName:m.workerName||null,cashBoxName:m.cashBoxName||null,customer:m.customer||customer,receivedAt:m.receivedAt||now(),shiftId:entry.shiftId});}const saved=await repo.getRental(shopId,id),savedMoves=await repo.listWalletMovements(shopId,id);if(action==='create')await recordManagerRentalActor(repo,req,id,'create',p);
    if(dateTimeAudit){
      const fmt=x=>x?`${x.date} ${x.time}`:'';
      const auditLines=[];
      if(dateTimeAudit.start)auditLines.push(`الاستلام: من ${fmt(dateTimeAudit.start.original)} إلى ${fmt(dateTimeAudit.start.changed)}`);
      if(dateTimeAudit.end)auditLines.push(`التسليم: من ${fmt(dateTimeAudit.end.original)} إلى ${fmt(dateTimeAudit.end.changed)}`);
      await notifyShop(repo,shopId,['manager'],`date-time-audit:${id}:${dateTimeAudit.changedAt}`,'rental_datetime_override','تعديل العامل تاريخ/وقت الإيجار',`${dateTimeAudit.workerName} عدّل بيانات الإيجار ${id}. ${auditLines.join(' | ')}`,'rentals',{rentalId:id,...dateTimeAudit});
    }
    const auditServerTime=now().toISOString(),auditDeviceTime=p.deviceTimestamp||p.deviceTime||p.returnedAt||p.closedAt||p.createdAt||null;
    const auditDelta=auditDeviceTime&&Number.isFinite(new Date(auditDeviceTime).getTime())?new Date(auditServerTime).getTime()-new Date(auditDeviceTime).getTime():null;
    const auditOperationId=String(p.operationId||req.body?.operationId||req.headers['idempotency-key']||`${action}:${id}`);
    await notifyShop(repo,shopId,['manager'],`rental-audit:${auditOperationId}`,'rental_audit',`تدقيق عملية إيجار: ${action}`,`عملية ${action} للإيجار ${id} بواسطة ${safeText(p.workerName||'',100)||'جهاز غير محدد'}`,'rentals',{rentalId:id,action,customer:saved.customer||customer,workerName:safeText(p.workerName||'',120),deviceId:req.shopLicense.device_id,deviceTimestamp:auditDeviceTime,deviceTime:auditDeviceTime,serverTimestamp:auditServerTime,serverTime:auditServerTime,deltaMs:auditDelta,syncStatus:'confirmed',operationId:auditOperationId,source:p.source||'online',returnedAt:saved.returned_at?iso(saved.returned_at):null,closedAt:saved.closed_at?iso(saved.closed_at):null});
    await notifyShop(repo,shopId,[req.shopLicense.role==='worker'?'manager':'worker'],`rental:${id}:${action}:${saved.updated_at||saved.created_at}`,'rental_activity',action==='create'?'إيجار جديد':action==='close'?'إرجاع معدة أو إقفال إيجار':'تحديث إيجار',`تم تنفيذ ${action==='create'?'إيجار جديد':action==='close'?'إرجاع أو إقفال':'تحديث إيجار'} للعميل ${safeText(saved.customer||'',100)}.`,'rentals',{rentalId:id,action});return{status:action==='create'?201:200,body:{ok:true,rental:rentalOut(saved,savedMoves.map(movementOut)),inventory:(await repo.listInventory(shopId)).map(inventoryOut)}};});if(result.status>=400){const opId=String(p.operationId||req.body?.operationId||req.headers['idempotency-key']||`${action}:${rentalId||'unknown'}`),rid=String(rentalId||p.id||'unknown'),reason=String(result.body?.message||`HTTP ${result.status}`);try{await Store.withTransaction(repo=>notifyShop(repo,shopId,['manager','worker'],`rental-audit-rejected:${opId}`,'rental_audit_rejected',`رفض عملية إيجار: ${action}`,reason,'rentals',{rentalId:rid,action,customer:p.customer||p.clientName||'',workerName:safeText(p.workerName||'',120),deviceId:req.shopLicense.device_id,deviceTimestamp:p.deviceTimestamp||p.returnedAt||p.createdAt||null,serverTimestamp:now().toISOString(),syncStatus:'rejected',operationId:opId,rejectionReason:reason,httpStatus:result.status}));}catch(auditErr){console.error('rental rejection audit failed',auditErr.message);}}sendResult(res,result); }));

// Shift persistence used by the existing worker interface.
app.post('/api/shop/:shopId/shifts/open',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{const b=req.body||{},shopId=req.shop.shopId,shiftId=String(b.shiftId||'').trim(),deviceId=req.shopLicense.device_id;if(!shiftId)return res.status(400).json({ok:false,message:'معرف الوردية مطلوب'});const result=await idempotent(req,shopId,'shift-open',async repo=>{const old=await repo.getShift(shopId,shiftId);if(old)return{status:old.device_id===deviceId?200:409,body:old.device_id===deviceId?{ok:true,shift:shiftOut(old)}:{ok:false,message:'معرف الوردية مستخدم لجهاز آخر'}};const open=await repo.findOpenShift(shopId,deviceId,String(b.periodKey||''));if(open)return{status:409,body:{ok:false,message:'توجد وردية مفتوحة لهذا الجهاز والفترة',shift:shiftOut(open)}};const saved=await repo.upsertShift(shopId,{id:shiftId,deviceId,workerName:String(b.workerName||''),periodKey:String(b.periodKey||''),openingCash:Number(b.openingCash)||0,openingCurrency:normCurrency(b.openingCurrency),status:'open',openedAt:b.openedAt||now()});return{status:201,body:{ok:true,shift:shiftOut(saved)}};});sendResult(res,result); }));
app.post('/api/shop/:shopId/shifts/:shiftId/close',...shopAuth,asyncRoute(async(req,res)=>{const result=await idempotent(req,req.shop.shopId,'shift-close',async repo=>{const old=await repo.getShift(req.shop.shopId,req.params.shiftId);if(!old)return{status:404,body:{ok:false,message:'الوردية غير موجودة'}};if(old.device_id!==req.shopLicense.device_id)return{status:403,body:{ok:false,message:'الوردية لا تخص هذا الجهاز'}};if(old.status!=='open')return{status:200,body:{ok:true,shift:shiftOut(old)}};const saved=await repo.upsertShift(req.shop.shopId,{id:old.id,deviceId:old.device_id,workerName:old.worker_name,periodKey:old.period_key,openingCash:old.opening_cash,openingCurrency:old.opening_currency,status:'closed',openedAt:old.opened_at,closedAt:now(),closingCash:Math.max(0,Number(req.body.closingCash)||0),expiredAt:old.expired_at});return{status:200,body:{ok:true,shift:shiftOut(saved)}};});sendResult(res,result); }));

// Maintenance reports and withdrawals are persisted in their dedicated tables, never in rules JSONB.
app.post('/api/shop/:shopId/maintenance',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{const b=req.body||{},shopId=req.shop.shopId;const result=await idempotent(req,shopId,'maintenance-create',async repo=>{const item=await repo.getInventoryItem(shopId,String(b.itemId||''));if(!item)return{status:404,body:{ok:false,message:'المعدة غير موجودة'}};const quantity=Math.max(1,Number(b.quantity)||1);if(item.available<quantity)return{status:409,body:{ok:false,message:'الكمية المتاحة غير كافية'}};const shift=await repo.getShift(shopId,String(b.shiftId||''));if(!shift||shift.device_id!==req.shopLicense.device_id||shift.status!=='open')return{status:409,body:{ok:false,message:'الوردية غير موجودة أو غير مفتوحة لهذا الجهاز'}};const id=generateId('maint');await repo.upsertInventoryItem(shopId,{id:item.id,name:item.name,quantity:item.quantity,available:item.available-quantity,price:item.price,minimumPrice:item.minimum_price??0});const saved=await repo.upsertMaintenanceReport(shopId,{id,itemId:item.id,itemName:item.name,quantity,reason:String(b.reason||''),workerName:String(b.workerName||shift.worker_name),shiftId:shift.id,status:'pending',createdAt:now()});await notifyShop(repo,shopId,['manager'],`maintenance:${id}`,'maintenance_report','بلاغ صيانة جديد',`${item.name}: ${safeText(b.reason,160)}`,'maintenance',{reportId:id,itemId:item.id,quantity});return{status:201,body:{ok:true,report:maintenanceOut(saved)}};});sendResult(res,result); }));
app.post('/api/shop/:shopId/maintenance/:id/decision',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{const result=await idempotent(req,req.shop.shopId,'maintenance-decision',async repo=>{const rows=await repo.listMaintenanceReports(req.shop.shopId),old=rows.find(x=>x.id===req.params.id);if(!old)return{status:404,body:{ok:false,message:'تقرير الصيانة غير موجود'}};if(old.status!=='pending')return{status:200,body:{ok:true,report:maintenanceOut(old)}};const approve=req.body.decision==='approve_replacement';if(!approve&&req.body.decision!=='reject')return{status:400,body:{ok:false,message:'قرار الصيانة غير صحيح'}};let replacementAdded=false;if(approve){const item=await repo.getInventoryItem(req.shop.shopId,old.item_id);if(item){await repo.upsertInventoryItem(req.shop.shopId,{id:item.id,name:item.name,quantity:item.quantity+old.quantity,available:item.available+old.quantity,price:item.price,minimumPrice:item.minimum_price??0});replacementAdded=true;}}const saved=await repo.upsertMaintenanceReport(req.shop.shopId,{id:old.id,itemId:old.item_id,itemName:old.item_name,quantity:old.quantity,reason:old.reason,workerName:old.worker_name,shiftId:old.shift_id,status:approve?'replacement_approved':'rejected',decidedAt:now(),decidedBy:req.shopLicense.device_id,replacementAdded,createdAt:old.created_at});await notifyShop(repo,req.shop.shopId,['worker'],`maintenance-decision:${old.id}`,'maintenance_decision','قرار بشأن بلاغ الصيانة',approve?'تم اعتماد توفير بديل للمعدة.':'تم رفض طلب البديل.','maintenance',{reportId:old.id,decision:req.body.decision});return{status:200,body:{ok:true,report:maintenanceOut(saved)}};});sendResult(res,result); }));
app.post('/api/shop/:shopId/withdrawals',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{const b=req.body||{},shopId=req.shop.shopId;const result=await idempotent(req,shopId,'withdrawal-create',async repo=>{const shift=await repo.getShift(shopId,String(b.shiftId||''));if(!shift||shift.device_id!==req.shopLicense.device_id||shift.status!=='open')return{status:409,body:{ok:false,message:'الوردية غير موجودة أو غير مفتوحة لهذا الجهاز'}};const amount=Number(b.amount);if(!Number.isFinite(amount)||amount<0)return{status:400,body:{ok:false,message:'مبلغ السحبية غير صحيح'}};const saved=await repo.upsertWithdrawal(shopId,{id:generateId('wd'),shiftId:shift.id,amount,currency:normCurrency(b.currency),reason:String(b.reason||''),recipient:String(b.recipient||''),workerName:String(b.workerName||shift.worker_name),status:'pending',createdAt:now()});await notifyShop(repo,shopId,['manager'],`withdrawal:${saved.id}`,'withdrawal_request','طلب سحبية جديد',`طلب العامل سحبية بقيمة ${amount} ${normCurrency(b.currency)}.`,'withdrawals',{withdrawalId:saved.id,amount,currency:normCurrency(b.currency)});return{status:201,body:{ok:true,withdrawal:withdrawalOut(saved)}};});sendResult(res,result); }));
app.post('/api/shop/:shopId/withdrawals/:id/decision',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{const result=await idempotent(req,req.shop.shopId,'withdrawal-decision',async repo=>{const rows=await repo.listWithdrawals(req.shop.shopId),old=rows.find(x=>x.id===req.params.id);if(!old)return{status:404,body:{ok:false,message:'السحبية غير موجودة'}};if(old.status!=='pending')return{status:200,body:{ok:true,withdrawal:withdrawalOut(old)}};if(!['approve','reject'].includes(req.body.decision))return{status:400,body:{ok:false,message:'قرار السحبية غير صحيح'}};const saved=await repo.upsertWithdrawal(req.shop.shopId,{id:old.id,shiftId:old.shift_id,amount:old.amount,currency:old.currency,reason:old.reason,recipient:old.recipient,workerName:old.worker_name,status:req.body.decision==='approve'?'approved':'rejected',decidedAt:now(),decidedBy:req.shopLicense.device_id,createdAt:old.created_at});await notifyShop(repo,req.shop.shopId,['worker'],`withdrawal-decision:${old.id}`,'withdrawal_decision','قرار طلب السحبية',req.body.decision==='approve'?'تم اعتماد السحبية.':'تم رفض السحبية.','withdrawals',{withdrawalId:old.id,decision:req.body.decision});return{status:200,body:{ok:true,withdrawal:withdrawalOut(saved)}};});sendResult(res,result); }));

app.get('/api/shop/:shopId/settings',...shopAuth,asyncRoute(async(req,res)=>{const data=await Store.read(async repo=>({settings:await repo.getSettings(req.shop.shopId),credentials:await repo.getSecurityCredentials(req.shop.shopId)}));const s=data.settings;res.json({ok:true,branding:{shopName:req.shop.shopName,logoBase64:req.shop.logoData||null,...(s?.branding||{})},rules:publicRules(s?.rules,data.credentials)});}));
app.put('/api/shop/:shopId/settings',...shopAuth,asyncRoute(async(req,res)=>{const result=await idempotent(req,req.shop.shopId,'settings-update',async repo=>{const old=await repo.getSettings(req.shop.shopId)||{branding:{},rules:{}},oldCredentials=await repo.getSecurityCredentials(req.shop.shopId);const body=req.body||{},branding=body.branding&&typeof body.branding==='object'?{...old.branding,...body.branding}:old.branding,rulePatch=body.rulePatch&&typeof body.rulePatch==='object'?body.rulePatch:null,incomingRules=body.rules&&typeof body.rules==='object'?{...body.rules}:null;let rules=old.rules||{};if(rulePatch){const allowed=['allowDiscount','allowCloseRental','allowWorkerEditStartDateTime','allowWorkerEditEndDateTime'];if(req.shopLicense.role!=='manager')return{status:403,body:{ok:false,message:'تعديل صلاحيات العامل متاح لمدير المحل فقط'}};for(const k of Object.keys(rulePatch))if(!allowed.includes(k)||typeof rulePatch[k]!=='boolean')return{status:400,body:{ok:false,message:'تحديث مفتاح الصلاحية غير صالح'}};rules={...rules,...rulePatch};}if(incomingRules&&['inventoryHalfDayByItem','allowWorkerEditStartDateTime','allowWorkerEditEndDateTime'].some(k=>Object.prototype.hasOwnProperty.call(incomingRules,k))&&req.shopLicense.role!=='manager')return{status:403,body:{ok:false,message:'تعديل صلاحيات العامل متاح لمدير المحل فقط'}};if(incomingRules){const credentialKeys=['pinRecoveryHash','pinRecoverySalt','pinRecoveryExpiresAt','pinRecoveryFailedAttempts','pinRecoveryMaxAttempts','pinRecoveryLockedUntil'];const credentialPatch={};for(const k of credentialKeys)if(Object.prototype.hasOwnProperty.call(incomingRules,k)){credentialPatch[k]=incomingRules[k];delete incomingRules[k];}rules={...rules,...incomingRules};if(Object.keys(credentialPatch).length){await repo.putSecurityCredentials(req.shop.shopId,{workerPinRecoveryHash:credentialPatch.pinRecoveryHash??oldCredentials?.worker_pin_recovery_hash??null,workerPinRecoverySalt:credentialPatch.pinRecoverySalt??oldCredentials?.worker_pin_recovery_salt??null,recoveryExpiresAt:credentialPatch.pinRecoveryExpiresAt??oldCredentials?.recovery_expires_at??null,failedAttempts:credentialPatch.pinRecoveryFailedAttempts??oldCredentials?.failed_attempts??0,maxAttempts:credentialPatch.pinRecoveryMaxAttempts??oldCredentials?.max_attempts??5,lockedUntil:credentialPatch.pinRecoveryLockedUntil??oldCredentials?.locked_until??null,updatedAt:now()});}}const cleanBranding={...branding};if(typeof cleanBranding.shopName==='string'&&cleanBranding.shopName.trim()){await repo.updateShop(req.shop.shopId,{shopName:cleanBranding.shopName.trim(),updatedAt:now()});cleanBranding.shopName=cleanBranding.shopName.trim();}const saved=await repo.putSettings(req.shop.shopId,{branding:cleanBranding,rules});const credentials=await repo.getSecurityCredentials(req.shop.shopId);if(req.shopLicense.role==='manager'&&incomingRules&&['amountFormat','receiptTimeMode','closeTimeMode','inventoryHalfDayByItem','allowWorkerEditStartDateTime','allowWorkerEditEndDateTime'].some(k=>Object.prototype.hasOwnProperty.call(incomingRules,k)))await notifyShop(repo,req.shop.shopId,['worker'],`settings:${sha256(JSON.stringify({amountFormat:rules.amountFormat,receiptTimeMode:rules.receiptTimeMode,closeTimeMode:rules.closeTimeMode,inventoryHalfDayByItem:rules.inventoryHalfDayByItem||{},allowWorkerEditStartDateTime:rules.allowWorkerEditStartDateTime===true,allowWorkerEditEndDateTime:rules.allowWorkerEditEndDateTime===true}))}`,'settings_changed','تم تحديث إعدادات المحل','غيّر المدير إعدادات المحل، ومنها السماح بنصف اليوم لبعض المعدات.','settings',{amountFormat:rules.amountFormat,receiptTimeMode:rules.receiptTimeMode,closeTimeMode:rules.closeTimeMode});return{status:200,body:{ok:true,branding:{shopName:cleanBranding.shopName||req.shop.shopName,logoBase64:req.shop.logoData||null,...(saved.branding||{})},rules:publicRules(saved.rules,credentials)}};});sendResult(res,result);}));



// Idempotency storage is a required server schema. Refuse startup rather than
// silently dropping historical keys or creating a non-unique replay store.
async function ensureInventoryMinimumPriceColumn(){
  const sql = `ALTER TABLE inventory_items
ADD COLUMN IF NOT EXISTS minimum_price
numeric(18,2) NOT NULL DEFAULT 0;`;
  try {
    await Store.withTransaction(repo=>repo.query(sql));
    console.log('Schema migration applied/verified: inventory_items.minimum_price numeric(18,2) NOT NULL DEFAULT 0');
  } catch (error) {
    console.error('Required schema migration failed: inventory_items.minimum_price', error);
    throw error;
  }
}

async function ensureIdempotencyRecordsTable(){
  const p=Store.getPool();
  await p.query(`CREATE TABLE IF NOT EXISTS public.idempotency_records (
    shop_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('in_progress','completed')),
    response_status INTEGER,
    response_body JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ,
    CONSTRAINT idempotency_records_shop_operation_key_unique UNIQUE(shop_id,operation,idempotency_key)
  )`);
  const duplicates=await p.query(`SELECT shop_id,operation,idempotency_key,COUNT(*)::int AS copies
    FROM public.idempotency_records GROUP BY shop_id,operation,idempotency_key HAVING COUNT(*)>1 LIMIT 10`);
  if(duplicates.rows.length){
    const sample=duplicates.rows.map(r=>`${r.shop_id}/${r.operation}/${r.idempotency_key} (${r.copies})`).join(', ');
    throw new Error(`idempotency_records contains duplicate keys; no rows were deleted. Resolve duplicates before startup: ${sample}`);
  }
  await p.query('CREATE UNIQUE INDEX IF NOT EXISTS idempotency_records_shop_operation_key_uidx ON public.idempotency_records(shop_id,operation,idempotency_key)');
  const check=await p.query(`SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND tablename='idempotency_records' AND indexdef ILIKE '%UNIQUE%shop_id%operation%idempotency_key%') AS ready`);
  if(!check.rows[0]?.ready)throw new Error('Required UNIQUE constraint/index for idempotency_records(shop_id,operation,idempotency_key) is missing');
  console.info('idempotency_records ready; UNIQUE(shop_id,operation,idempotency_key) verified');
}

async function ensureOperationalSyncSchema(){
  const p=Store.getPool();
  await p.query(`CREATE TABLE IF NOT EXISTS public.shop_sequences (shop_id TEXT PRIMARY KEY,next_invoice_number BIGINT NOT NULL DEFAULT 1)`);
  await p.query(`CREATE TABLE IF NOT EXISTS public.maintenance_reports (shop_id TEXT NOT NULL,id TEXT NOT NULL,item_id TEXT NOT NULL,item_name TEXT NOT NULL,quantity INTEGER NOT NULL DEFAULT 1,reason TEXT,worker_name TEXT,shift_id TEXT,status TEXT NOT NULL DEFAULT 'pending',decided_at TIMESTAMPTZ,decided_by TEXT,replacement_added INTEGER,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(shop_id,id))`);
  await p.query(`CREATE TABLE IF NOT EXISTS public.maintenance_jobs (shop_id TEXT NOT NULL,job_id TEXT NOT NULL,report_id TEXT,item_id TEXT NOT NULL,item_name TEXT NOT NULL,quantity INTEGER NOT NULL DEFAULT 1,fault_description TEXT NOT NULL,repair_description TEXT,repair_cost NUMERIC(18,2) NOT NULL DEFAULT 0,currency TEXT NOT NULL DEFAULT 'YER',status TEXT NOT NULL DEFAULT 'open',reported_by TEXT,repaired_by TEXT,out_at TIMESTAMPTZ NOT NULL DEFAULT now(),repaired_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(shop_id,job_id))`);
  await p.query('CREATE UNIQUE INDEX IF NOT EXISTS shop_sequences_shop_uidx ON public.shop_sequences(shop_id)');
  await p.query('CREATE UNIQUE INDEX IF NOT EXISTS maintenance_reports_shop_id_uidx ON public.maintenance_reports(shop_id,id)');
  await p.query('CREATE INDEX IF NOT EXISTS maintenance_jobs_shop_created_idx ON public.maintenance_jobs(shop_id,created_at DESC)');
  await p.query(`CREATE TABLE IF NOT EXISTS public.sync_records (shop_id TEXT NOT NULL,entity_type TEXT NOT NULL,record_id TEXT NOT NULL,version BIGINT NOT NULL DEFAULT 1,data JSONB NOT NULL DEFAULT '{}'::jsonb,deleted BOOLEAN NOT NULL DEFAULT false,updated_by_device TEXT,updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(shop_id,entity_type,record_id))`);
  await p.query(`CREATE TABLE IF NOT EXISTS public.sync_operations (shop_id TEXT NOT NULL,operation_id TEXT NOT NULL,device_id TEXT,entity_type TEXT NOT NULL,record_id TEXT NOT NULL,operation_type TEXT NOT NULL,base_version BIGINT NOT NULL DEFAULT 0,payload JSONB NOT NULL DEFAULT '{}'::jsonb,status TEXT NOT NULL,response JSONB,client_created_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(shop_id,operation_id))`);
  await p.query(`CREATE TABLE IF NOT EXISTS public.sync_conflicts (conflict_id TEXT PRIMARY KEY,shop_id TEXT NOT NULL,entity_type TEXT NOT NULL,record_id TEXT NOT NULL,server_version BIGINT NOT NULL,base_version BIGINT NOT NULL,server_data JSONB,client_data JSONB,client_operation_id TEXT,server_device_id TEXT,client_device_id TEXT,conflicting_fields JSONB NOT NULL DEFAULT '[]'::jsonb,status TEXT NOT NULL DEFAULT 'open',resolution JSONB,resolved_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await p.query('CREATE INDEX IF NOT EXISTS sync_records_shop_updated_idx ON public.sync_records(shop_id,updated_at)');
  await p.query('CREATE INDEX IF NOT EXISTS sync_conflicts_shop_status_idx ON public.sync_conflicts(shop_id,status,created_at)');
  await p.query(`CREATE TABLE IF NOT EXISTS public.backup_restore_batches (shop_id TEXT NOT NULL,batch_id TEXT NOT NULL,device_id TEXT,manifest_hash TEXT NOT NULL,operation_count INTEGER NOT NULL DEFAULT 0,accepted_count INTEGER NOT NULL DEFAULT 0,duplicate_count INTEGER NOT NULL DEFAULT 0,conflict_count INTEGER NOT NULL DEFAULT 0,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(shop_id,batch_id))`);
  console.info('Operational schema ready: shop_sequences, maintenance and sync tables');
}

async function ensureManagerRentalActorAuditTable(){
  const p=Store.getPool();
  await p.query(`CREATE TABLE IF NOT EXISTS public.rental_manager_actor_audit (
    audit_id BIGSERIAL PRIMARY KEY,
    shop_id TEXT NOT NULL,
    rental_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK(event_type IN ('create','close','update','account','settle','return')),
    actor_role TEXT NOT NULL CHECK(actor_role='manager'),
    actor_name TEXT NOT NULL,
    device_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT rental_manager_actor_audit_operation_unique UNIQUE(shop_id,operation_id,event_type)
  )`);
  await p.query('CREATE INDEX IF NOT EXISTS rental_manager_actor_audit_rental_idx ON public.rental_manager_actor_audit(shop_id,rental_id,occurred_at DESC)');
  const r=await p.query("SELECT to_regclass('public.rental_manager_actor_audit') AS relation");
  if(!r.rows[0]?.relation)throw new Error('rental_manager_actor_audit missing');
  console.info('rental_manager_actor_audit ready');
}

async function ensureRecoveryRequestsTable(){
  const p=Store.getPool();
  await p.query(`CREATE TABLE IF NOT EXISTS public.recovery_requests (
    request_id TEXT PRIMARY KEY,
    shop_id TEXT NULL,
    device_id TEXT NOT NULL,
    role TEXT NOT NULL,
    otp_hash TEXT NULL,
    status TEXT NOT NULL DEFAULT 'pending_admin_code',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    issued_at TIMESTAMPTZ NULL,
    verified_at TIMESTAMPTZ NULL,
    expires_at TIMESTAMPTZ NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0
  )`);
  await p.query('CREATE INDEX IF NOT EXISTS recovery_requests_status_created_idx ON public.recovery_requests(status,created_at DESC)');
  const r=await p.query("SELECT to_regclass('public.recovery_requests') AS relation");
  if(!r.rows[0]?.relation)throw new Error('recovery_requests missing');
  console.info('recovery_requests ready');
}

async function ensureAppChatMessagesTable(){
  const p=Store.getPool();
  await p.query(`CREATE TABLE IF NOT EXISTS public.app_chat_messages (
    message_id TEXT NOT NULL, shop_id TEXT NOT NULL REFERENCES public.shops(shop_id) ON DELETE CASCADE,
    sender_role TEXT NOT NULL, sender_device_id TEXT NOT NULL, sender_name TEXT NULL, body TEXT NOT NULL,
    client_created_at TIMESTAMPTZ NOT NULL DEFAULT now(), server_received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    delivered_at TIMESTAMPTZ NULL, read_at TIMESTAMPTZ NULL
  )`);
  await p.query(`ALTER TABLE public.app_chat_messages
    ADD COLUMN IF NOT EXISTS message_id TEXT, ADD COLUMN IF NOT EXISTS shop_id TEXT,
    ADD COLUMN IF NOT EXISTS sender_role TEXT DEFAULT 'worker', ADD COLUMN IF NOT EXISTS sender_device_id TEXT DEFAULT 'legacy',
    ADD COLUMN IF NOT EXISTS sender_name TEXT, ADD COLUMN IF NOT EXISTS body TEXT DEFAULT '',
    ADD COLUMN IF NOT EXISTS client_created_at TIMESTAMPTZ DEFAULT now(),
    ADD COLUMN IF NOT EXISTS server_received_at TIMESTAMPTZ DEFAULT now(),
    ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ`);
  await p.query(`UPDATE public.app_chat_messages SET message_id='legacy_'||md5(ctid::text) WHERE message_id IS NULL OR message_id=''`);
  await p.query(`UPDATE public.app_chat_messages SET sender_role='worker' WHERE sender_role IS NULL OR sender_role=''`);
  await p.query(`UPDATE public.app_chat_messages SET sender_device_id='legacy' WHERE sender_device_id IS NULL OR sender_device_id=''`);
  await p.query(`UPDATE public.app_chat_messages SET body='' WHERE body IS NULL`);
  await p.query(`UPDATE public.app_chat_messages SET client_created_at=COALESCE(client_created_at,server_received_at,now()), server_received_at=COALESCE(server_received_at,client_created_at,now())`);
  await p.query('CREATE UNIQUE INDEX IF NOT EXISTS app_chat_messages_shop_message_uidx ON public.app_chat_messages(shop_id,message_id)');
  await p.query('CREATE INDEX IF NOT EXISTS app_chat_messages_shop_received_idx ON public.app_chat_messages(shop_id,server_received_at DESC,message_id)');
  const r=await p.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='app_chat_messages'");
  const cols=new Set(r.rows.map(x=>x.column_name));
  const required=['message_id','shop_id','sender_role','sender_device_id','sender_name','body','client_created_at','server_received_at','delivered_at','read_at'];
  const missing=required.filter(x=>!cols.has(x)); if(missing.length)throw new Error('app_chat_messages missing columns: '+missing.join(','));
  console.info('app_chat_messages ready');
}

async function ensureAdminAnnouncementsTables(){
  const p=Store.getPool();
  await p.query(`CREATE TABLE IF NOT EXISTS public.admin_announcements (
    announcement_id TEXT PRIMARY KEY, shop_id TEXT NULL REFERENCES public.shops(shop_id) ON DELETE CASCADE,
    title TEXT NOT NULL, body TEXT NOT NULL, created_by TEXT NOT NULL DEFAULT 'admin',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), active BOOLEAN NOT NULL DEFAULT TRUE
  )`);
  await p.query(`ALTER TABLE public.admin_announcements
    ADD COLUMN IF NOT EXISTS announcement_id TEXT, ADD COLUMN IF NOT EXISTS shop_id TEXT,
    ADD COLUMN IF NOT EXISTS title TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS body TEXT DEFAULT '',
    ADD COLUMN IF NOT EXISTS created_by TEXT DEFAULT 'admin', ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now(),
    ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT TRUE`);
  await p.query(`UPDATE public.admin_announcements SET announcement_id='legacy_ann_'||md5(ctid::text) WHERE announcement_id IS NULL OR announcement_id=''`);
  await p.query(`UPDATE public.admin_announcements SET title='' WHERE title IS NULL`);
  await p.query(`UPDATE public.admin_announcements SET body='' WHERE body IS NULL`);
  await p.query(`UPDATE public.admin_announcements SET created_by='admin' WHERE created_by IS NULL OR created_by=''`);
  await p.query(`UPDATE public.admin_announcements SET created_at=COALESCE(created_at,now()),active=COALESCE(active,TRUE)`);
  await p.query('CREATE UNIQUE INDEX IF NOT EXISTS admin_announcements_id_uidx ON public.admin_announcements(announcement_id)');
  await p.query('CREATE INDEX IF NOT EXISTS admin_announcements_scope_created_idx ON public.admin_announcements(active,shop_id,created_at DESC)');
  await p.query(`CREATE TABLE IF NOT EXISTS public.announcement_reads (
    announcement_id TEXT NOT NULL REFERENCES public.admin_announcements(announcement_id) ON DELETE CASCADE,
    shop_id TEXT NOT NULL REFERENCES public.shops(shop_id) ON DELETE CASCADE,
    device_id TEXT NOT NULL, read_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  await p.query(`ALTER TABLE public.announcement_reads
    ADD COLUMN IF NOT EXISTS announcement_id TEXT, ADD COLUMN IF NOT EXISTS shop_id TEXT,
    ADD COLUMN IF NOT EXISTS device_id TEXT, ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ DEFAULT now()`);
  await p.query('UPDATE public.announcement_reads SET read_at=COALESCE(read_at,now())');
  await p.query('CREATE UNIQUE INDEX IF NOT EXISTS announcement_reads_announcement_shop_device_uidx ON public.announcement_reads(announcement_id,shop_id,device_id)');
  await p.query('CREATE INDEX IF NOT EXISTS announcement_reads_shop_device_idx ON public.announcement_reads(shop_id,device_id,read_at DESC)');
  const check=await p.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=ANY($1::text[])",[['admin_announcements','announcement_reads']]);
  const found=new Set(check.rows.map(x=>x.table_name+'.'+x.column_name));
  const required=['admin_announcements.announcement_id','admin_announcements.shop_id','admin_announcements.title','admin_announcements.body','admin_announcements.created_by','admin_announcements.created_at','admin_announcements.active','announcement_reads.announcement_id','announcement_reads.shop_id','announcement_reads.device_id','announcement_reads.read_at'];
  const missing=required.filter(x=>!found.has(x)); if(missing.length)throw new Error('announcement schema missing columns: '+missing.join(','));
  console.info('admin_announcements and announcement_reads ready');
}

async function ensureAppNotificationsTable(){
  const p=Store.getPool();
  await p.query(`CREATE TABLE IF NOT EXISTS public.app_notifications (
    notification_id TEXT PRIMARY KEY, shop_id TEXT NULL,
    recipient_role TEXT NOT NULL CHECK(recipient_role IN ('admin','manager','worker')),
    recipient_device_id TEXT NULL, source_event_id TEXT NOT NULL, kind TEXT NOT NULL,
    title TEXT NOT NULL, body TEXT NOT NULL, target TEXT NOT NULL, payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), read_at TIMESTAMPTZ NULL
  )`);
  await p.query(`ALTER TABLE public.app_notifications
    ADD COLUMN IF NOT EXISTS notification_id TEXT, ADD COLUMN IF NOT EXISTS shop_id TEXT,
    ADD COLUMN IF NOT EXISTS recipient_role TEXT DEFAULT 'manager', ADD COLUMN IF NOT EXISTS recipient_device_id TEXT,
    ADD COLUMN IF NOT EXISTS source_event_id TEXT, ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'legacy',
    ADD COLUMN IF NOT EXISTS title TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS body TEXT DEFAULT '',
    ADD COLUMN IF NOT EXISTS target TEXT DEFAULT '', ADD COLUMN IF NOT EXISTS payload JSONB DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now(), ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ`);
  await p.query(`UPDATE public.app_notifications SET notification_id='legacy_ntf_'||md5(ctid::text) WHERE notification_id IS NULL OR notification_id=''`);
  await p.query(`UPDATE public.app_notifications SET source_event_id='legacy:'||notification_id WHERE source_event_id IS NULL OR source_event_id=''`);
  await p.query(`UPDATE public.app_notifications SET recipient_role='manager' WHERE recipient_role IS NULL OR recipient_role NOT IN ('admin','manager','worker')`);
  await p.query(`UPDATE public.app_notifications SET kind=COALESCE(NULLIF(kind,''),'legacy'),title=COALESCE(title,''),body=COALESCE(body,''),target=COALESCE(target,''),payload=COALESCE(payload,'{}'::jsonb),created_at=COALESCE(created_at,now()) WHERE kind IS NULL OR title IS NULL OR body IS NULL OR target IS NULL OR payload IS NULL OR created_at IS NULL`);
  await p.query('CREATE UNIQUE INDEX IF NOT EXISTS app_notifications_id_uidx ON public.app_notifications(notification_id)');
  await p.query('CREATE UNIQUE INDEX IF NOT EXISTS app_notifications_recipient_event_uidx ON public.app_notifications(recipient_role,recipient_device_id,source_event_id)');
  await p.query('CREATE INDEX IF NOT EXISTS app_notifications_admin_unread_idx ON public.app_notifications(recipient_role,read_at,created_at DESC)');
  await p.query('CREATE INDEX IF NOT EXISTS app_notifications_device_created_idx ON public.app_notifications(recipient_device_id,created_at DESC)');
  const r=await p.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='app_notifications'");
  const cols=new Set(r.rows.map(x=>x.column_name));const required=['notification_id','shop_id','recipient_role','recipient_device_id','source_event_id','kind','title','body','target','payload','created_at','read_at'];
  const missing=required.filter(x=>!cols.has(x));if(missing.length)throw new Error('app_notifications missing columns: '+missing.join(','));
  console.info('app_notifications ready');
}

async function ensureActivationRequestsTable(){
  const p=Store.getPool();
  await p.query(`CREATE TABLE IF NOT EXISTS public.activation_requests (
    request_id TEXT PRIMARY KEY, shop_id TEXT NULL REFERENCES public.shops(shop_id) ON DELETE CASCADE,
    device_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('worker','manager')),
    app_type TEXT NOT NULL CHECK(app_type IN ('worker','manager')), shop_name_snapshot TEXT NULL,
    status TEXT NOT NULL DEFAULT 'pending', license_id TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  await p.query(`ALTER TABLE public.activation_requests
    ADD COLUMN IF NOT EXISTS request_id TEXT, ADD COLUMN IF NOT EXISTS shop_id TEXT,
    ADD COLUMN IF NOT EXISTS device_id TEXT, ADD COLUMN IF NOT EXISTS role TEXT DEFAULT 'worker',
    ADD COLUMN IF NOT EXISTS app_type TEXT DEFAULT 'worker', ADD COLUMN IF NOT EXISTS shop_name_snapshot TEXT,
    ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending', ADD COLUMN IF NOT EXISTS license_id TEXT,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now(), ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now()`);
  await p.query(`UPDATE public.activation_requests SET request_id='legacy_act_'||md5(ctid::text) WHERE request_id IS NULL OR request_id=''`);
  await p.query(`UPDATE public.activation_requests SET role='worker' WHERE role IS NULL OR role NOT IN ('worker','manager')`);
  await p.query(`UPDATE public.activation_requests SET app_type=role WHERE app_type IS NULL OR app_type NOT IN ('worker','manager')`);
  await p.query(`UPDATE public.activation_requests SET status='pending' WHERE status IS NULL OR status=''`);
  await p.query(`UPDATE public.activation_requests SET created_at=COALESCE(created_at,now()),updated_at=COALESCE(updated_at,created_at,now())`);
  await p.query('CREATE UNIQUE INDEX IF NOT EXISTS activation_requests_id_uidx ON public.activation_requests(request_id)');
  await p.query('CREATE INDEX IF NOT EXISTS activation_requests_device_status_idx ON public.activation_requests(device_id,role,status,created_at DESC)');
  const r=await p.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='activation_requests'");
  const cols=new Set(r.rows.map(x=>x.column_name));const required=['request_id','shop_id','device_id','role','app_type','shop_name_snapshot','status','license_id','created_at','updated_at'];
  const missing=required.filter(x=>!cols.has(x));if(missing.length)throw new Error('activation_requests missing columns: '+missing.join(','));
  console.info('activation_requests ready');
}
async function expirePendingActivationRequests(repo){return repo.query("UPDATE public.activation_requests SET status='expired',updated_at=now() WHERE status='pending' AND created_at<=now()-interval '5 minutes' RETURNING request_id");}

const validRole = v => v === 'manager' ? 'manager' : 'worker';
const safeText = (v, max=2000) => String(v ?? '').trim().slice(0,max);
const makeNotificationId = () => generateId('ntf');
async function addAppNotification(repo, {shopId=null, role, deviceId=null, sourceEventId, kind, title, body, target, payload={}}) {
  const id=makeNotificationId();
  const q=await repo.query(`INSERT INTO app_notifications
    (notification_id,shop_id,recipient_role,recipient_device_id,source_event_id,kind,title,body,target,payload)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
    ON CONFLICT DO NOTHING RETURNING notification_id`,
    [id,shopId,role,deviceId,sourceEventId,kind,title,body,target,JSON.stringify(payload||{})]);
  return q.rows[0]?.notification_id || null;
}
async function notifyShop(repo, shopId, roles, sourceEventId, kind, title, body, target, payload={}) {
  const licenses=await repo.listLicenses(shopId);
  for(const l of licenses) if(l.active&&l.device_id&&roles.includes(l.role))
    await addAppNotification(repo,{shopId,role:l.role,deviceId:l.device_id,sourceEventId,kind,title,body,target,payload});
}
function changedKeys(base, next) {
  const keys=new Set([...Object.keys(base||{}),...Object.keys(next||{})]);
  return [...keys].filter(k=>JSON.stringify((base||{})[k])!==JSON.stringify((next||{})[k]));
}
const {findSyncConflicts} = require('./sync-conflict-policy');
function clientChangedKeysForMissingBase(clientData) {
  const keys=Object.keys(clientData||{});
  return keys.length?keys:['unknown-base'];
}
async function applySyncOperation(repo, shopId, deviceId, op) {
  const operationId=safeText(op.operationId,160), entityType=safeText(op.entityType,60), recordId=safeText(op.recordId,160);
  if(!operationId||!entityType||!recordId) return {status:'rejected',reason:'operationId/entityType/recordId مطلوب'};
  const prior=await repo.query('SELECT response FROM sync_operations WHERE shop_id=$1 AND operation_id=$2',[shopId,operationId]);
  if(prior.rows[0]) return {...(prior.rows[0].response||{}),status:'duplicate'};
  const currentQ=await repo.query('SELECT version,data,deleted,updated_by_device FROM sync_records WHERE shop_id=$1 AND entity_type=$2 AND record_id=$3 FOR UPDATE',[shopId,entityType,recordId]);
  const current=currentQ.rows[0]||null, currentVersion=Number(current?.version||0), baseVersion=Math.max(0,Number(op.baseVersion)||0);
  const clientData=op.operationType==='delete'?{...(op.payload||{}),deleted:true}:{...(op.payload||{})};
  let nextData=clientData, conflictFields=[];
  if(current && currentVersion!==baseVersion) {
    const baseData=op.baseData&&typeof op.baseData==='object'?op.baseData:{};
    const serverData=current.data||{};
    conflictFields=findSyncConflicts(baseData,serverData,clientData,op.operationType);
    if(!op.baseData) conflictFields=clientChangedKeysForMissingBase(clientData);
    if(conflictFields.length) {
      const conflictId=generateId('conf');
      await repo.query(`INSERT INTO sync_conflicts(conflict_id,shop_id,entity_type,record_id,server_version,base_version,server_data,client_data,client_operation_id,server_device_id,client_device_id,conflicting_fields)
        VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12::jsonb)`,
        [conflictId,shopId,entityType,recordId,currentVersion,baseVersion,JSON.stringify(serverData),JSON.stringify(clientData),operationId,current.updated_by_device,deviceId,JSON.stringify(conflictFields)]);
      const response={status:'conflict',conflictId,recordId,entityType,serverVersion:currentVersion,conflictingFields:conflictFields};
      await repo.query(`INSERT INTO sync_operations(shop_id,operation_id,device_id,entity_type,record_id,operation_type,base_version,payload,status,response,client_created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'conflict',$9::jsonb,$10)`,[shopId,operationId,deviceId,entityType,recordId,String(op.operationType||'upsert'),baseVersion,JSON.stringify(op.payload||{}),JSON.stringify(response),op.clientCreatedAt||now()]);
      return response;
    }
    nextData={...serverData,...clientData};
  }
  const nextVersion=currentVersion+1, deleted=op.operationType==='delete'||clientData.deleted===true;
  await repo.query(`INSERT INTO sync_records(shop_id,entity_type,record_id,version,data,deleted,updated_by_device,updated_at)
    VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,now())
    ON CONFLICT(shop_id,entity_type,record_id) DO UPDATE SET version=EXCLUDED.version,data=EXCLUDED.data,deleted=EXCLUDED.deleted,updated_by_device=EXCLUDED.updated_by_device,updated_at=now()`,
    [shopId,entityType,recordId,nextVersion,JSON.stringify(nextData),deleted,deviceId]);
  const response={status:'applied',recordId,entityType,version:nextVersion,data:nextData,deleted};
  await repo.query(`INSERT INTO sync_operations(shop_id,operation_id,device_id,entity_type,record_id,operation_type,base_version,payload,status,response,client_created_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'applied',$9::jsonb,$10)`,[shopId,operationId,deviceId,entityType,recordId,String(op.operationType||'upsert'),baseVersion,JSON.stringify(op.payload||{}),JSON.stringify(response),op.clientCreatedAt||now()]);
  await repo.query(`INSERT INTO app_notifications(notification_id,shop_id,recipient_role,recipient_device_id,source_event_id,kind,title,body,target,payload)
    SELECT $1, $2, l.role, l.device_id, $3, $4, $5, $6, $7, $8::jsonb FROM licenses l
    WHERE l.shop_id=$2 AND l.active=true AND l.device_id IS NOT NULL AND l.device_id<>$9 AND l.role IN ('worker','manager')
    ON CONFLICT(recipient_role,recipient_device_id,source_event_id) DO NOTHING`,
    [makeNotificationId(),shopId,operationId,entityType,entityType==='rental'?'إيجار أو حركة جديدة':'تحديث جديد',`تمت مزامنة ${entityType} جديد`,entityType==='rental'?'rentals':'home',JSON.stringify({entityType,recordId}),deviceId]);
  return response;
}

// Device activation request: worker requests go directly to administration without shop selection.
app.post('/api/auth/activation-request',asyncRoute(async(req,res)=>{
  let diagnosticStage='validate_input';
  try {
    const b=req.body||{},deviceId=safeText(b.deviceId,180),role=validRole(b.role),requestCounter=Math.max(1,Math.min(1000000,Number.parseInt(b.counter,10)||1));
    if(!deviceId)return res.status(400).json({ok:false,message:'معرف الجهاز مطلوب'});
    if(role==='worker'){
      const result=await Store.withTransaction(async repo=>{
        diagnosticStage='find_pending_request';
        const old=await repo.query("SELECT * FROM public.activation_requests WHERE device_id=$1 AND role='worker' AND status IN ('pending','code_issued') ORDER BY created_at DESC LIMIT 1 FOR UPDATE",[deviceId]);
        if(old.rows[0]){
          const ageMs=Date.now()-new Date(old.rows[0].created_at).getTime();
          if(old.rows[0].status==='code_issued')return{status:200,body:{ok:true,requestId:old.rows[0].request_id,status:'code_issued',duplicate:true,remainingSeconds:0}};
          if(ageMs<300000)return{status:200,body:{ok:true,requestId:old.rows[0].request_id,status:'pending',duplicate:true,remainingSeconds:Math.max(0,Math.ceil((300000-ageMs)/1000))}};
          await repo.query("UPDATE public.activation_requests SET status='expired',updated_at=now() WHERE request_id=$1 AND status='pending'",[old.rows[0].request_id]);
        }
        const requestId=safeText(b.requestId,160)||generateId('act');
        diagnosticStage='insert_activation_request';
        await repo.query(`INSERT INTO activation_requests(request_id,shop_id,device_id,role,app_type,shop_name_snapshot,status) VALUES($1,NULL,$2,'worker','worker',NULL,'pending')`,[requestId,deviceId]);
        diagnosticStage='create_admin_notification';
        await addAppNotification(repo,{role:'admin',sourceEventId:`activation:${requestId}`,kind:'activation_request',title:'طلب تفعيل عامل',body:`عامل يطلب كود تفعيل — الجهاز: ${deviceId} — رقم المحاولة: ${requestCounter}`,target:'activation-requests',payload:{requestId,shopId:null,shopName:null,appType:'worker',deviceId,counter:requestCounter,createdAt:now().toISOString()}});
        return{status:201,body:{ok:true,requestId,status:'pending',remainingSeconds:300}};
      });
      return sendResult(res,result);
    }
    // Preserve the existing manager activation path; worker requests never use it.
    const shopName=safeText(b.shopName,180);
    if(!shopName)return res.status(400).json({ok:false,message:'اسم المحل مطلوب لطلب تفعيل المدير'});
    const requestId=safeText(b.requestId,160)||generateId('act');
    const result=await Store.withTransaction(async repo=>{
      const old=await repo.query("SELECT * FROM public.activation_requests WHERE device_id=$1 AND role=$2 AND status IN ('pending','code_issued') ORDER BY created_at DESC LIMIT 1 FOR UPDATE",[deviceId,role]);
      if(old.rows[0]){const ageMs=Date.now()-new Date(old.rows[0].created_at).getTime();if(old.rows[0].status==='code_issued')return{status:200,body:{ok:true,requestId:old.rows[0].request_id,status:'code_issued',duplicate:true,remainingSeconds:0}};if(ageMs<300000)return{status:200,body:{ok:true,requestId:old.rows[0].request_id,status:'pending',duplicate:true,remainingSeconds:Math.max(0,Math.ceil((300000-ageMs)/1000))}};await repo.query("UPDATE public.activation_requests SET status='expired',updated_at=now() WHERE request_id=$1 AND status='pending'",[old.rows[0].request_id]);}
      await repo.query(`INSERT INTO activation_requests(request_id,shop_id,device_id,role,app_type,shop_name_snapshot,status) VALUES($1,NULL,$2,$3,$3,$4,'pending')`,[requestId,deviceId,role,shopName]);
      await addAppNotification(repo,{role:'admin',sourceEventId:`activation:${requestId}`,kind:'activation_request',title:'طلب تفعيل جديد',body:`طلب مدير محل تفعيل جهاز — ${shopName}`,target:'activation-requests',payload:{requestId,shopId:null,shopName,appType:role,deviceId,createdAt:now().toISOString()}});
      return{status:201,body:{ok:true,requestId,status:'pending',remainingSeconds:300}};
    });sendResult(res,result);
  } catch(err) {const diagnostic={event:'activation_request_diagnostic',stage:diagnosticStage};if(err&&err.code)diagnostic.postgresCode=String(err.code).slice(0,32);if(err&&err.table)diagnostic.table=String(err.table).slice(0,128);if(err&&err.column)diagnostic.column=String(err.column).slice(0,128);console.error(JSON.stringify(diagnostic));throw err;}
}));

app.get('/api/auth/activation-request/status',asyncRoute(async(req,res)=>{
  const deviceId=safeText(req.query?.deviceId,180),role=validRole(req.query?.role);
  if(!deviceId)return res.status(400).json({ok:false,message:'معرف الجهاز مطلوب'});
  const out=await Store.withTransaction(async repo=>{
    const q=await repo.query("SELECT * FROM public.activation_requests WHERE device_id=$1 AND role=$2 ORDER BY created_at DESC LIMIT 1 FOR UPDATE",[deviceId,role]);
    let a=q.rows[0];if(!a)return{status:'none',remainingSeconds:0};
    const ageMs=Date.now()-new Date(a.created_at).getTime();
    if(a.status==='pending'&&ageMs>=300000){
      const expired=await repo.query("UPDATE public.activation_requests SET status='expired',updated_at=now() WHERE request_id=$1 AND status='pending' RETURNING *",[a.request_id]);
      if(expired.rows[0])a=expired.rows[0];
    }
    let code=null;
    if(a.status==='code_issued'||a.status==='approved'){
      const n=await repo.query("SELECT payload FROM app_notifications WHERE kind='activation_code_issued' AND recipient_device_id=$1 AND source_event_id=$2 ORDER BY created_at DESC LIMIT 1",[deviceId,`activation-code:${a.request_id}`]);
      code=n.rows[0]?.payload?.verificationCode||null;
    }
    return{status:a.status,requestId:a.request_id,shopId:a.shop_id,remainingSeconds:a.status==='pending'?Math.max(0,Math.ceil((300000-ageMs)/1000)):0,verificationCode:code};
  });
  res.json({ok:true,...out});
}));
app.get('/api/admin/activation-requests',requireAdmin,asyncRoute(async(req,res)=>{
  const rows=await Store.withTransaction(async repo=>{
    await expirePendingActivationRequests(repo);
    return repo.query(`SELECT a.*,s.shop_name FROM public.activation_requests a LEFT JOIN shops s ON s.shop_id=a.shop_id ORDER BY a.created_at DESC LIMIT 500`);
  });
  const shops=await Store.read(async repo=>{let all=[],offset=0,page;do{page=await repo.listShops({limit:500,offset});all.push(...page);offset+=page.length;}while(page.length);const out=[];for(const row of all){const shop=shopOut(row),licenses=await repo.listLicenses(shop.shopId);for(const role of ['manager','worker']){const occupied=licenses.some(l=>l.role===role&&l.active===true&&!!l.device_id);out.push({shopId:shop.shopId,shopName:shop.shopName,active:shop.active,role,roleLabel:role==='manager'?'مدير المحل':'العامل',available:!occupied});}}return out;});
  res.json({ok:true,shops,requests:rows.rows.map(r=>({requestId:r.request_id,shopId:r.shop_id,shopName:r.shop_name||r.shop_name_snapshot,deviceId:r.device_id,role:r.role,appType:r.app_type,status:r.status,createdAt:iso(r.created_at)}))});
}));
app.post('/api/admin/activation-requests/:requestId/issue',requireAdmin,asyncRoute(async(req,res)=>{
  const result=await Store.withTransaction(async repo=>{
    const q=await repo.query('SELECT * FROM public.activation_requests WHERE request_id=$1 FOR UPDATE',[req.params.requestId]);let a=q.rows[0];if(!a)return{status:404,body:{ok:false,message:'طلب التفعيل غير موجود'}};
    if(a.status==='pending'&&Date.now()-new Date(a.created_at).getTime()>=300000){
      await repo.query("UPDATE public.activation_requests SET status='expired',updated_at=now() WHERE request_id=$1 AND status='pending'",[a.request_id]);
      return{status:410,body:{ok:false,expired:true,message:'انتهت صلاحية طلب التفعيل بعد خمس دقائق؛ اطلب كوداً جديداً'}};
    }
    if(a.status==='expired')return{status:410,body:{ok:false,expired:true,message:'انتهت صلاحية طلب التفعيل؛ اطلب كوداً جديداً'}};
    if(a.status==='code_issued'||a.status==='approved')return{status:409,body:{ok:false,message:'تم إصدار كود لهذا الطلب مسبقاً'}};
    if(a.status!=='pending')return{status:409,body:{ok:false,message:'حالة طلب التفعيل لا تسمح بإصدار كود'}};
    let shop;
    if(a.role==='worker'){
      const selectedShopId=safeText(req.body?.shopId,180);
      if(!selectedShopId)return{status:400,body:{ok:false,message:'اختر المحل قبل إصدار كود تفعيل العامل'}};
      const shopRow=await repo.getShop(selectedShopId);
      if(!shopRow)return{status:404,body:{ok:false,message:'المحل المختار غير موجود؛ لم يتم إنشاء أي محل'}};
      shop=shopOut(shopRow);
      if(!shop.active)return{status:409,body:{ok:false,message:'المحل المختار موقوف؛ لا يمكن إصدار كود لهذا المحل'}};
    }else if(a.role==='manager'){
      const requestedShopName=safeText(a.shop_name_snapshot,180);
      if(!requestedShopName)return{status:400,body:{ok:false,message:'اسم المحل غير موجود في طلب المدير؛ لم يتم إنشاء محل'}};
      await repo.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`mustajer-shop-name:${requestedShopName.toLowerCase()}`]);
      const sameName=await repo.query('SELECT * FROM public.shops WHERE lower(trim(shop_name))=lower(trim($1)) ORDER BY created_at FOR UPDATE',[requestedShopName]);
      if(sameName.rows.length){
        const namedShops=sameName.rows.map(shopOut);
        for(const candidate of namedShops){
          const managerSlot=await repo.query("SELECT id,device_id,active FROM public.licenses WHERE shop_id=$1 AND role='manager' AND active=true ORDER BY created_at DESC LIMIT 1 FOR UPDATE",[candidate.shopId]);
          if(managerSlot.rows[0])return{status:409,body:{ok:false,message:'يوجد مدير محل مفعّل بهذا الاسم بالفعل؛ لم يتم إنشاء محل مكرر.'}};
        }
        shop=namedShops[0];
      }else{ 
        const newShopId=generateId('shop');
        const created=await repo.insertShop({shopId:newShopId,shopName:requestedShopName,maxDevices:2,planType:'free',months:null,days:null,subscriptionPrice:0,subscriptionCurrency:null,expiresAt:null,active:true,createdAt:now(),updatedAt:now()});
        if(!created)return{status:409,body:{ok:false,message:'تعذر إنشاء محل المدير؛ حاول مرة أخرى'}};
        shop=shopOut(created);
      }
    }else{
      return{status:400,body:{ok:false,message:'نوع طلب التفعيل غير مدعوم'}};
    }

    await repo.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`mustajer-license-role:${shop.shopId}:${a.role}`]);
    const existing=await repo.query('SELECT * FROM public.licenses WHERE shop_id=$1 AND role=$2 ORDER BY CASE WHEN device_id=$3 THEN 0 ELSE 1 END,created_at DESC FOR UPDATE',[shop.shopId,a.role,a.device_id]);
    // Issuing a code must not unlink the currently working device. The previous
    // device remains active until the new device proves possession of this code
    // through /auth/activate; that endpoint performs the atomic role replacement.
    const reusable=existing.rows.find(l=>l.device_id===a.device_id)
      ||existing.rows.find(l=>l.active===true&&!l.device_id)
      ||existing.rows.find(l=>!l.active)
      ||existing.rows.find(l=>!l.device_id);
    const code=generateSixDigitCode(),licenseId=reusable?.id||generateId('lic');
    let license;
    if(reusable){
      const keepExistingBinding=reusable.active===true&&!!reusable.device_id;
      const patch={verificationCodeHash:sha256(code),active:true,updatedAt:now()};
      if(!keepExistingBinding){patch.deviceId=null;patch.activatedAt=null;}
      license=await repo.updateLicense(shop.shopId,licenseId,patch);
    }else{
      const bound=(await repo.listLicenses(shop.shopId)).filter(x=>x.active&&x.device_id).length;
      if(bound>=shop.maxDevices)return{status:409,body:{ok:false,message:'تم الوصول للحد الأقصى للأجهزة المسموحة لهذا المحل'}};
      license=await repo.insertLicense(shop.shopId,{id:licenseId,verificationCodeHash:sha256(code),role:a.role,active:true,createdAt:now()});
    }
    if(!license)return{status:409,body:{ok:false,message:'تعذر إنشاء أو تحديث ترخيص الجهاز'}};
    await repo.query("UPDATE public.activation_requests SET shop_id=$2,status='code_issued',license_id=$3,updated_at=now() WHERE request_id=$1",[a.request_id,shop.shopId,licenseId]);
    await addAppNotification(repo,{shopId:shop.shopId,role:a.role,deviceId:a.device_id,sourceEventId:`activation-code:${a.request_id}`,kind:'activation_code_issued',title:'تم إصدار كود التفعيل',body:`وصل كودك من الإدارة: ${code}`,target:'activation',payload:{requestId:a.request_id,shopId:shop.shopId,shopName:shop.shopName,verificationCode:code}});
    return{status:201,body:{ok:true,requestId:a.request_id,shopId:shop.shopId,shopName:shop.shopName,role:a.role,verificationCode:code}};
  });sendResult(res,result);
}));

app.get('/api/notifications',...shopAuth,asyncRoute(async(req,res)=>{
  const q=await Store.read(async repo=>{await createSubscriptionAlerts(repo);return repo.query(`SELECT notification_id,kind,title,body,target,payload,created_at,read_at FROM app_notifications
    WHERE (shop_id=$1 OR shop_id IS NULL) AND ((recipient_role=$2 AND (recipient_device_id IS NULL OR recipient_device_id=$3)))
    ORDER BY created_at DESC LIMIT 300`,[req.shop.shopId,req.shopLicense.role,req.shopLicense.device_id]);});
  res.json({ok:true,notifications:q.rows.map(n=>({id:n.notification_id,kind:n.kind,title:n.title,body:n.body,target:n.target,payload:n.payload,createdAt:iso(n.created_at),readAt:iso(n.read_at)})),unreadCount:q.rows.filter(n=>!n.read_at).length});
}));
app.post('/api/notifications/:id/read',...shopAuth,asyncRoute(async(req,res)=>{
  const q=await Store.read(repo=>repo.query(`UPDATE app_notifications SET read_at=COALESCE(read_at,now()) WHERE notification_id=$1 AND (shop_id=$2 OR shop_id IS NULL) AND (recipient_role=$3 OR recipient_role='admin') AND (recipient_device_id IS NULL OR recipient_device_id=$4) RETURNING notification_id`,[req.params.id,req.shop.shopId,req.shopLicense.role,req.shopLicense.device_id]));
  res.json({ok:true,updated:q.rows.length>0});
}));
app.post('/api/admin/notifications/:id/read',requireAdmin,asyncRoute(async(req,res)=>{const q=await Store.read(repo=>repo.query("UPDATE app_notifications SET read_at=COALESCE(read_at,now()) WHERE notification_id=$1 AND recipient_role='admin' RETURNING notification_id",[req.params.id]));res.json({ok:true,updated:q.rows.length>0});}));
// Delete only the admin-facing notification row; the activation_requests record and its pending counter are untouched.
app.delete('/api/admin/notifications/:id',requireAdmin,asyncRoute(async(req,res)=>{const q=await Store.read(repo=>repo.query("DELETE FROM app_notifications WHERE notification_id=$1 AND recipient_role='admin' AND kind='activation_request' RETURNING notification_id",[req.params.id]));res.json({ok:true,deleted:q.rows.length>0});}));
app.delete('/api/admin/notifications/read/activation-requests',requireAdmin,asyncRoute(async(req,res)=>{const q=await Store.read(repo=>repo.query("DELETE FROM app_notifications WHERE recipient_role='admin' AND kind='activation_request' AND read_at IS NOT NULL RETURNING notification_id"));res.json({ok:true,deletedCount:q.rows.length});}));
async function createSubscriptionAlerts(repo) {
  const shops=[];let offset=0,page;
  do { page=await repo.listShops({limit:500,offset});shops.push(...page);offset+=page.length; } while(page.length);
  for(const row of shops){const shop=shopOut(row);if(shop.planType==='free'||!shop.expiresAt)continue;const remaining=Math.ceil((new Date(shop.expiresAt).getTime()-Date.now())/86400000);const status=remaining<=0?'expired':remaining<=7?'near_expiry':null;if(!status)continue;
    const source=`subscription:${shop.shopId}:${status}:${shop.expiresAt}`;
    await addAppNotification(repo,{role:'admin',sourceEventId:source,kind:status,title:status==='expired'?'انتهاء اشتراك محل':'اقتراب انتهاء اشتراك محل',body:`${shop.shopName} — ${status==='expired'?'انتهى الاشتراك':'متبقي '+Math.max(0,remaining)+' يوم'}`,target:`shop:${shop.shopId}:subscription`,payload:{shopId:shop.shopId,shopName:shop.shopName,expiresAt:shop.expiresAt,remainingDays:remaining}});
    await notifyShop(repo,shop.shopId,['manager','worker'],source,status,'حالة الاشتراك',status==='expired'?'انتهى اشتراك المحل.':'اقترب موعد انتهاء اشتراك المحل.', 'subscription',{shopId:shop.shopId,expiresAt:shop.expiresAt,remainingDays:remaining});
  }
}
app.get('/api/admin/notifications',requireAdmin,asyncRoute(async(req,res)=>{const q=await Store.read(async repo=>{await createSubscriptionAlerts(repo);return repo.query("SELECT notification_id,kind,title,body,target,payload,created_at,read_at FROM app_notifications WHERE recipient_role='admin' ORDER BY created_at DESC LIMIT 300");});res.json({ok:true,notifications:q.rows.map(n=>({id:n.notification_id,kind:n.kind,title:n.title,body:n.body,target:n.target,payload:n.payload,createdAt:iso(n.created_at),readAt:iso(n.read_at)})),unreadCount:q.rows.filter(n=>!n.read_at).length});}));

// Sync schema is provisioned idempotently during startup; fail clearly if an operator has removed required objects.
async function checkSyncSchema(repo, includeOperations=true) {
  const names=includeOperations?['sync_records','sync_operations','sync_conflicts']:['sync_records','sync_conflicts'];
  const q=await repo.query("SELECT name,to_regclass('public.'||name) AS relation FROM unnest($1::text[]) AS name",[names]);
  const missing=q.rows.filter(x=>!x.relation).map(x=>x.name);
  if(missing.length){const e=new Error('جداول المزامنة غير مهيأة في قاعدة البيانات: '+missing.join('، ')+'. يلزم تجهيزها في قاعدة البيانات قبل استخدام المزامنة.');e.status=503;e.code='SYNC_SCHEMA_MISSING';throw e;}
}

// Conflict-aware operation log. Actual device-side queue and entity adapters are implemented in the three clients.
app.post('/api/shop/:shopId/sync/push',...shopAuth,asyncRoute(async(req,res)=>{
  if(!Array.isArray(req.body?.operations))return res.status(400).json({ok:false,message:'operations يجب أن تكون قائمة'});
  const operations=req.body.operations.slice(0,200),results=[];
  const result=await Store.withTransaction(async repo=>{await checkSyncSchema(repo,true);for(const op of operations)results.push(await applySyncOperation(repo,req.shop.shopId,req.shopLicense.device_id,op));return{status:200,body:{ok:true,results,applied:results.filter(x=>x.status==='applied').length,duplicates:results.filter(x=>x.status==='duplicate').length,conflicts:results.filter(x=>x.status==='conflict').length}};});sendResult(res,result);
}));
app.get('/api/shop/:shopId/sync/pull',...shopAuth,asyncRoute(async(req,res)=>{
  const since=String(req.query.since||'1970-01-01T00:00:00.000Z');
  const data=await Store.read(async repo=>{await checkSyncSchema(repo,false);return ({records:await repo.query('SELECT entity_type,record_id,version,data,deleted,updated_at FROM sync_records WHERE shop_id=$1 AND updated_at>$2 ORDER BY updated_at,entity_type,record_id',[req.shop.shopId,since]),conflicts:await repo.query("SELECT conflict_id,entity_type,record_id,server_version,base_version,server_data,client_data,conflicting_fields,status,created_at FROM sync_conflicts WHERE shop_id=$1 AND status='open' ORDER BY created_at",[req.shop.shopId]),bootstrap:{settings:await repo.getSettings(req.shop.shopId),inventory:await repo.listInventory(req.shop.shopId),rentals:await repo.listRentals(req.shop.shopId)}});});
  res.json({ok:true,serverTime:now().toISOString(),records:data.records.rows,conflicts:data.conflicts.rows,bootstrap:{settings:data.bootstrap.settings,inventory:data.bootstrap.inventory.map(inventoryOut),rentals:data.bootstrap.rentals.map(r=>rentalOut(r))}});
}));
app.post('/api/shop/:shopId/sync/conflicts/:conflictId/resolve',...shopAuth,asyncRoute(async(req,res)=>{
  if(req.shopLicense.role!=='manager')return res.status(403).json({ok:false,message:'حسم تعارضات المحل متاح لمدير المحل فقط'});
  const choice=req.body?.choice;if(!['server','client','merged'].includes(choice))return res.status(400).json({ok:false,message:'choice يجب أن يكون server أو client أو merged'});
  const result=await Store.withTransaction(async repo=>{const q=await repo.query("SELECT * FROM sync_conflicts WHERE conflict_id=$1 AND shop_id=$2 AND status='open' FOR UPDATE",[req.params.conflictId,req.shop.shopId]);const c=q.rows[0];if(!c)return{status:404,body:{ok:false,message:'التعارض غير موجود أو حُسم مسبقاً'}};const data=choice==='server'?c.server_data:choice==='client'?c.client_data:req.body.merged;if(!data||typeof data!=='object'||Array.isArray(data))return{status:400,body:{ok:false,message:'البيانات المركبة غير صحيحة'}};const current=await repo.query('SELECT version FROM sync_records WHERE shop_id=$1 AND entity_type=$2 AND record_id=$3 FOR UPDATE',[req.shop.shopId,c.entity_type,c.record_id]);const version=Number(current.rows[0]?.version||c.server_version)+1;await repo.query(`UPDATE sync_records SET version=$4,data=$5::jsonb,deleted=$6,updated_by_device=$7,updated_at=now() WHERE shop_id=$1 AND entity_type=$2 AND record_id=$3`,[req.shop.shopId,c.entity_type,c.record_id,version,JSON.stringify(data),data.deleted===true,req.shopLicense.device_id]);await repo.query("UPDATE sync_conflicts SET status='resolved',resolution=$2::jsonb,resolved_at=now() WHERE conflict_id=$1",[c.conflict_id,JSON.stringify({choice,data,resolvedBy:req.shopLicense.device_id})]);return{status:200,body:{ok:true,conflictId:c.conflict_id,version,data}};});sendResult(res,result);
}));

// Chat is shop-scoped; administration has no route to message bodies.
app.get('/api/shop/:shopId/chat',...shopAuth,asyncRoute(async(req,res)=>{const q=await Store.read(repo=>repo.query('SELECT * FROM app_chat_messages WHERE shop_id=$1 ORDER BY server_received_at,message_id LIMIT 1000',[req.shop.shopId]));res.json({ok:true,messages:q.rows.map(m=>({id:m.message_id,shopId:m.shop_id,senderRole:m.sender_role,senderDeviceId:m.sender_device_id,senderName:m.sender_device_id==='admin'?'إدارة مستأجر':(m.sender_name?.startsWith('ADMIN_REPLY:')?(m.sender_name.split(':').slice(2).join(':')==='manager'?'مدير المحل':'العامل'):m.sender_name),body:m.body,clientCreatedAt:iso(m.client_created_at),serverReceivedAt:iso(m.server_received_at),deliveredAt:iso(m.delivered_at),readAt:iso(m.read_at)}))});}));
app.post('/api/shop/:shopId/chat',...shopAuth,asyncRoute(async(req,res)=>{const b=req.body||{},messageId=safeText(b.messageId,160),body=safeText(b.body,4000);if(!messageId||!body)return res.status(400).json({ok:false,message:'messageId ونص الرسالة مطلوبان'});const result=await Store.withTransaction(async repo=>{const q=await repo.query(`INSERT INTO app_chat_messages(message_id,shop_id,sender_role,sender_device_id,sender_name,body,client_created_at)
  VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(shop_id,message_id) DO NOTHING RETURNING *`,[messageId,req.shop.shopId,req.shopLicense.role,req.shopLicense.device_id,b.replyToAdminMessageId?`ADMIN_REPLY:${safeText(b.replyToAdminMessageId,160)}:${safeText(b.senderName,80)||req.shopLicense.role}`:safeText(b.senderName,120),body,b.clientCreatedAt||now()]);let row=q.rows[0];if(!row){const old=await repo.query('SELECT * FROM app_chat_messages WHERE shop_id=$1 AND message_id=$2',[req.shop.shopId,messageId]);row=old.rows[0];}if(row&&row.sender_device_id===req.shopLicense.device_id){if(b.replyToAdminMessageId){await addAppNotification(repo,{role:'admin',sourceEventId:`admin-chat-reply:${messageId}`,kind:'admin_chat_reply',title:'رد جديد على رسالة الإدارة',body:`${req.shop.shopName||req.shop.shopId} — ${req.shopLicense.role==='manager'?'مدير المحل':'العامل'} رد على رسالة الإدارة`,target:'admin-chat',payload:{shopId:req.shop.shopId,messageId,replyToAdminMessageId:safeText(b.replyToAdminMessageId,160)}});}else{await notifyShop(repo,req.shop.shopId,[req.shopLicense.role==='worker'?'manager':'worker'],`chat:${messageId}`,'chat_message','رسالة جديدة',`رسالة من ${row.sender_name||'المستخدم'}`,'chat',{messageId});}}return{status:201,body:{ok:true,message:{id:row.message_id,serverReceivedAt:iso(row.server_received_at)}}};});sendResult(res,result);}));
app.post('/api/shop/:shopId/chat/:messageId/read',...shopAuth,asyncRoute(async(req,res)=>{const q=await Store.read(repo=>repo.query('UPDATE app_chat_messages SET read_at=COALESCE(read_at,now()),delivered_at=COALESCE(delivered_at,now()) WHERE shop_id=$1 AND message_id=$2 AND sender_device_id<>$3 RETURNING message_id',[req.shop.shopId,req.params.messageId,req.shopLicense.device_id]));res.json({ok:true,updated:q.rows.length>0});}));

// Stage C: complete repair lifecycle, shop-scoped history and announcements.
app.get('/api/shop/:shopId/maintenance/jobs',...shopAuth,asyncRoute(async(req,res)=>{const q=await Store.listMaintenanceJobs(req.shop.shopId);res.json({ok:true,jobs:q.rows.map(x=>({...x,repairCost:Number(x.repair_cost),outAt:iso(x.out_at),repairedAt:iso(x.repaired_at)}))});}));
app.post('/api/shop/:shopId/maintenance/jobs',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{if(req.shopLicense.role!=='manager')return res.status(403).json({ok:false,message:'تسجيل الإصلاح متاح لمدير المحل فقط'});const b=req.body||{},jobId=safeText(b.jobId,160)||safeText(req.headers['idempotency-key'],160)||generateId('repair'),itemId=safeText(b.itemId,160),repairCost=Number(b.repairCost||0);if(!itemId||!safeText(b.faultDescription,2000)||!safeText(b.repairDescription,2000)||!Number.isFinite(repairCost)||repairCost<0)return res.status(400).json({ok:false,message:'بيانات العطل والإصلاح والتكلفة مطلوبة وصحيحة'});const result=await Store.withTransaction(async repo=>{const item=await repo.getInventoryItem(req.shop.shopId,itemId);if(!item)return{status:404,body:{ok:false,message:'المعدة غير موجودة'}};const quantity=Math.max(1,Number(b.quantity)||1);const priorJob=await repo.query('SELECT * FROM maintenance_jobs WHERE shop_id=$1 AND job_id=$2 FOR UPDATE',[req.shop.shopId,jobId]);if(priorJob.rows[0]?.status==='repaired')return{status:200,body:{ok:true,job:priorJob.rows[0],duplicate:true}};let reportId=safeText(b.reportId,160)||null;if(!reportId){const match=await repo.query("SELECT id FROM maintenance_reports WHERE shop_id=$1 AND item_id=$2 AND quantity=$3 AND status='pending' ORDER BY created_at,id LIMIT 1 FOR UPDATE",[req.shop.shopId,itemId,quantity]);reportId=match.rows[0]?.id||null;}const outAt=b.outAt?new Date(b.outAt):now(),repairedAt=b.repairedAt?new Date(b.repairedAt):now();if(Number.isNaN(outAt.getTime())||Number.isNaN(repairedAt.getTime())||repairedAt<outAt)return{status:400,body:{ok:false,message:'تواريخ الصيانة غير صحيحة'}};const saved=await repo.query(`INSERT INTO maintenance_jobs(shop_id,job_id,report_id,item_id,item_name,quantity,fault_description,repair_description,repair_cost,currency,status,reported_by,repaired_by,out_at,repaired_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'repaired',$11,$12,$13,$14) ON CONFLICT(shop_id,job_id) DO UPDATE SET repair_description=EXCLUDED.repair_description,repair_cost=EXCLUDED.repair_cost,currency=EXCLUDED.currency,status='repaired',repaired_by=EXCLUDED.repaired_by,repaired_at=EXCLUDED.repaired_at,updated_at=now() RETURNING *`,[req.shop.shopId,jobId,reportId,itemId,item.name,quantity,safeText(b.faultDescription,2000),safeText(b.repairDescription,2000),repairCost,normCurrency(b.currency),safeText(b.reportedBy,120),safeText(b.repairedBy,120)||req.shopLicense.device_id,outAt,repairedAt]);await repo.upsertInventoryItem(req.shop.shopId,{id:item.id,name:item.name,quantity:item.quantity,available:Math.min(item.quantity,item.available+quantity),price:item.price,minimumPrice:item.minimum_price??0});if(reportId)await repo.query("UPDATE maintenance_reports SET status='repaired',decided_at=$3,decided_by=$4 WHERE shop_id=$1 AND id=$2 AND status='pending'",[req.shop.shopId,reportId,repairedAt,req.shopLicense.device_id]);await notifyShop(repo,req.shop.shopId,['worker'],`repair:${jobId}`,'maintenance_repaired','تمت إعادة المعدة من الصيانة',`${item.name} أصبحت متاحة للتأجير.`,'inventory',{itemId,jobId});await repo.query('INSERT INTO feature_audit_log(shop_id,event_id,actor_device_id,actor_role,event_type,entity_id,details) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) ON CONFLICT DO NOTHING',[req.shop.shopId,`repair:${jobId}`,req.shopLicense.device_id,'manager','maintenance_repaired',jobId,JSON.stringify({itemId,repairCost,currency:b.currency||'YER'})]);return{status:201,body:{ok:true,job:saved.rows[0]}};});sendResult(res,result);}));
app.get('/api/shop/:shopId/maintenance/summary',...shopAuth,asyncRoute(async(req,res)=>{const q=await Store.read(repo=>repo.query('SELECT item_id,item_name,COUNT(*)::int AS repair_count,COALESCE(SUM(repair_cost),0)::numeric AS total_cost FROM maintenance_jobs WHERE shop_id=$1 AND status=\'repaired\' GROUP BY item_id,item_name ORDER BY item_name',[req.shop.shopId]));res.json({ok:true,items:q.rows.map(x=>({...x,totalCost:Number(x.total_cost)}))});}));
app.get('/api/shop/:shopId/history/search',...shopAuth,asyncRoute(async(req,res)=>{
  const term=safeText(req.query.q,160),date=safeText(req.query.date,10),month=safeText(req.query.month,7),year=safeText(req.query.year,4);
  const params=[req.shop.shopId];
  let where='shop_id=$1';
  if(term){params.push(`%${term}%`);const n=params.length;where+=` AND (customer ILIKE $${n} OR customer_phone ILIKE $${n} OR item_name ILIKE $${n} OR id ILIKE $${n} OR invoice_number::text ILIKE $${n} OR ('INV-' || lpad(invoice_number::text,6,'0')) ILIKE $${n})`;}
  if(date){params.push(date);where+=` AND COALESCE(start_date,created_at::date)=$${params.length}::date`;}
  else if(month){params.push(month);where+=` AND to_char(COALESCE(start_date,created_at::date)::date,'YYYY-MM')=$${params.length}`;}
  else if(year){params.push(year);where+=` AND to_char(COALESCE(start_date,created_at::date)::date,'YYYY')=$${params.length}`;}
  // Return the complete rental row through the same canonical mapper used by bootstrap.
  // No LIMIT is applied: historical records must remain searchable regardless of age.
  const data=await Store.read(async repo=>{const q=await repo.query(`SELECT * FROM rentals WHERE ${where} ORDER BY COALESCE(start_date,created_at::date) DESC,created_at DESC,id`,params);const movements=await listShopMovements(repo,req.shop.shopId);const byRental=new Map();for(const m of movements){const a=byRental.get(m.rental_id)||[];a.push(movementOut(m));byRental.set(m.rental_id,a);}return q.rows.map(r=>rentalOut(r,byRental.get(r.id)||[]));});
  const results=data;
  res.json({ok:true,results,total:results.length});
}));
app.get('/api/shop/:shopId/announcements',...shopAuth,asyncRoute(async(req,res)=>{const q=await Store.listAnnouncements(req.shop.shopId,req.shopLicense.device_id);res.json({ok:true,announcements:q.rows.map(x=>({id:x.announcement_id,shopId:x.shop_id,title:x.title,body:x.body,createdAt:iso(x.created_at),read:x.is_read,readAt:iso(x.read_at)}))});}));
app.post('/api/shop/:shopId/announcements/:id/read',...shopAuth,asyncRoute(async(req,res)=>{const q=await Store.markAnnouncementRead(req.shop.shopId,req.params.id,req.shopLicense.device_id);res.json({ok:true,updated:q.rows.length>0});}));
async function checkAdminChatSchema(repo) {
  const q=await repo.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=ANY($1::text[])",[['app_chat_messages','shops']]);
  const found=new Set(q.rows.map(x=>x.table_name+'.'+x.column_name));
  const required=['app_chat_messages.message_id','app_chat_messages.shop_id','app_chat_messages.sender_role','app_chat_messages.sender_device_id','app_chat_messages.sender_name','app_chat_messages.body','app_chat_messages.client_created_at','app_chat_messages.server_received_at','app_chat_messages.delivered_at','app_chat_messages.read_at','shops.shop_id','shops.shop_name'];
  const missing=required.filter(x=>!found.has(x));
  if(missing.length){const e=new Error('بنية جدول الدردشة الحالية غير مكتملة: '+missing.join('، '));e.status=503;e.code='ADMIN_CHAT_SCHEMA_MISSING';throw e;}
}

// Administration messages share app_chat_messages with shop conversations; no parallel chat store.
app.post('/api/admin/chat/messages',requireAdmin,asyncRoute(async(req,res)=>{
  const b=req.body||{},body=safeText(b.body,4000),recipientRole=safeText(b.recipientRole,20),shopId=safeText(b.shopId,180);
  if(!body||!['manager','worker','all'].includes(recipientRole))return res.status(400).json({ok:false,message:'نص الرسالة ونوع المستلم مطلوبان'});
  const result=await Store.withTransaction(async repo=>{
    await checkAdminChatSchema(repo);
    const shops=shopId?[await repo.getShop(shopId)].filter(Boolean):await repo.listShops({limit:5000,offset:0});
    if(shopId&&!shops.length)return{status:404,body:{ok:false,message:'المحل غير موجود'}};
    let sent=0;const createdAt=now();
    for(const shop of shops){const licenses=await repo.listLicenses(shop.shop_id||shop.shopId);for(const lic of licenses){if(!lic.active||!lic.device_id)continue;if(recipientRole!=='all'&&lic.role!==recipientRole)continue;
      const messageId=generateId('adminmsg'),role=lic.role;
      await repo.query(`INSERT INTO app_chat_messages(message_id,shop_id,sender_role,sender_device_id,sender_name,body,client_created_at) VALUES($1,$2,'manager','admin',$3,$4,$5) ON CONFLICT(shop_id,message_id) DO NOTHING`,[messageId,shop.shop_id||shop.shopId,`ADMIN_TO:${role}:إدارة مستأجر`,body,createdAt]);
      await addAppNotification(repo,{shopId:shop.shop_id||shop.shopId,role,deviceId:lic.device_id,sourceEventId:`admin-chat:${messageId}`,kind:'admin_chat_message',title:'رسالة من إدارة مستأجر',body:body.slice(0,240),target:'chat',payload:{messageId}});sent++;
    }}
    return{status:201,body:{ok:true,sentCount:sent}};
  });sendResult(res,result);
}));
app.get('/api/admin/chat/messages',requireAdmin,asyncRoute(async(req,res)=>{
  const q=await Store.read(async repo=>{await checkAdminChatSchema(repo);return repo.query(`SELECT m.*,s.shop_name FROM app_chat_messages m LEFT JOIN shops s ON s.shop_id=m.shop_id WHERE m.sender_device_id='admin' OR m.sender_name LIKE 'ADMIN_REPLY:%' ORDER BY m.server_received_at DESC LIMIT 1000`);});
  const messages=q.rows.map(m=>({id:m.message_id,shopId:m.shop_id,shopName:m.shop_name||m.shop_id,senderRole:m.sender_role,senderDeviceId:m.sender_device_id,senderName:m.sender_name,body:m.body,clientCreatedAt:iso(m.client_created_at),serverReceivedAt:iso(m.server_received_at),deliveredAt:iso(m.delivered_at),readAt:iso(m.read_at),isAdminMessage:m.sender_device_id==='admin',replyToAdminMessageId:m.sender_name?.startsWith('ADMIN_REPLY:')?m.sender_name.split(':')[1]:null}));
  res.json({ok:true,messages});
}));

app.get('/api/admin/announcements',requireAdmin,asyncRoute(async(req,res)=>{const q=await Store.read(repo=>repo.query(`SELECT a.announcement_id,a.shop_id,a.title,a.body,a.created_at,COUNT(r.device_id)::int AS read_count FROM admin_announcements a LEFT JOIN announcement_reads r ON r.announcement_id=a.announcement_id GROUP BY a.announcement_id,a.shop_id,a.title,a.body,a.created_at ORDER BY a.created_at DESC LIMIT 500`));res.json({ok:true,announcements:q.rows.map(x=>({...x,createdAt:iso(x.created_at)}))});}));
app.post('/api/admin/announcements',requireAdmin,asyncRoute(async(req,res)=>{const b=req.body||{},title=safeText(b.title,180),body=safeText(b.body,4000),shopId=b.shopId?safeText(b.shopId,120):null;if(!title||!body)return res.status(400).json({ok:false,message:'العنوان والنص مطلوبان'});const result=await Store.withTransaction(async repo=>{if(shopId&&!await repo.getShop(shopId))return{status:404,body:{ok:false,message:'المحل المحدد غير موجود'}};const id=generateId('ann');const q=await repo.query('INSERT INTO admin_announcements(announcement_id,shop_id,title,body,created_by) VALUES($1,$2,$3,$4,$5) RETURNING *',[id,shopId,title,body,'admin']);const shops=shopId?[shopOut(await repo.getShop(shopId))]:await (async()=>{let a=[],off=0,pg;do{pg=await repo.listShops({limit:500,offset:off});a.push(...pg);off+=pg.length;}while(pg.length);return a.map(shopOut)})();for(const sh of shops)await notifyShop(repo,sh.shopId,['manager','worker'],`announcement:${id}:${sh.shopId}`,'announcement','منشور إداري جديد',title,'announcements',{announcementId:id,shopId:sh.shopId});return{status:201,body:{ok:true,announcement:q.rows[0],targetShopCount:shops.length}};});sendResult(res,result);}));

// Backup files stay on the user's device. Server accepts only a manifest + original operation IDs.
app.post('/api/shop/:shopId/backup/restore',...shopAuth,asyncRoute(async(req,res)=>{
  const b=req.body||{},manifest=b.manifest||{},ops=Array.isArray(b.operations)?b.operations:[],snapshot=b.snapshot||null;
  if(manifest.shopId!==req.shop.shopId)return res.status(409).json({ok:false,message:'النسخة الاحتياطية تخص محلاً آخر'});
  if(!b.batchId||!manifest.createdAt)return res.status(400).json({ok:false,message:'بيانات النسخة غير مكتملة'});
  if(snapshot&&(!snapshot.bootstrap||typeof snapshot.bootstrap!=='object'))return res.status(400).json({ok:false,message:'بيانات لقطة النسخة غير مكتملة'});
  const hash=sha256(JSON.stringify({manifest,operationIds:ops.map(x=>x.operationId),snapshot}));
  const result=await Store.withTransaction(async repo=>{
    if(ops.length)await checkSyncSchema(repo,true);
    const prior=await repo.query('SELECT * FROM backup_restore_batches WHERE shop_id=$1 AND batch_id=$2',[req.shop.shopId,b.batchId]);
    if(prior.rows[0])return prior.rows[0].manifest_hash!==hash?{status:409,body:{ok:false,message:'معرف دفعة الاستعادة مستخدم لنسخة مختلفة'}}:{status:200,body:{ok:true,duplicateBatch:true,...prior.rows[0]}};
    let applied=0,duplicates=0,conflicts=0,restored={inventory:0,rentals:0,movements:0,shifts:0,maintenance:0,withdrawals:0};
    // Restore is merge/upsert-only: it never deletes newer or unrelated shop records.
    if(snapshot){const boot=snapshot.bootstrap,branding=boot.branding||{},rules=boot.rules||{};await repo.putSettings(req.shop.shopId,{branding,rules});
      for(const x of (boot.inventory||[])){if(!x.id)continue;const priorItem=await repo.getInventoryItem(req.shop.shopId,String(x.id));await repo.upsertInventoryItem(req.shop.shopId,{id:String(x.id),name:x.name||x.itemName||'',quantity:Number(x.quantity??x.qty??x.total)||0,available:Number(x.available??x.quantity??x.qty??x.total)||0,price:Number(x.price)||0,minimumPrice:Number(x.minimumPrice??x.minimum_price??priorItem?.minimum_price??0)||0});restored.inventory++;}
      for(const x of (boot.rentals||[])){if(!x.id&&!x.rentalId)continue;if(!x.invoiceNumber)continue;await repo.upsertRental(req.shop.shopId,x);restored.rentals++;for(const m of (x.walletMovements||[])){if(!m.id||!m.shiftId)continue;await repo.upsertWalletMovement(req.shop.shopId,{...m,rentalId:x.id||x.rentalId});restored.movements++;}}
      for(const x of (boot.shifts||[])){if(!x.id&&!x.shiftId)continue;await repo.upsertShift(req.shop.shopId,x);restored.shifts++;}
      for(const x of (boot.maintenanceReports||[])){if(!x.id)continue;await repo.upsertMaintenanceReport(req.shop.shopId,x);restored.maintenance++;}
      for(const x of (boot.withdrawals||[])){if(!x.id)continue;await repo.upsertWithdrawal(req.shop.shopId,x);restored.withdrawals++;}
      for(const m of (snapshot.chat||[])){const messageId=safeText(m.id||m.messageId,160),body=safeText(m.body,4000);if(!messageId||!body)continue;await repo.query(`INSERT INTO app_chat_messages(message_id,shop_id,sender_role,sender_device_id,sender_name,body,client_created_at,server_received_at,delivered_at,read_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(shop_id,message_id) DO NOTHING`,[messageId,req.shop.shopId,validRole(m.senderRole),m.senderDeviceId||req.shopLicense.device_id,safeText(m.senderName,120),body,m.clientCreatedAt||m.serverReceivedAt||now(),m.serverReceivedAt||now(),m.deliveredAt||null,m.readAt||null]);}
      for(const a of (snapshot.announcements||[])){const announcementId=safeText(a.id||a.announcementId,160),title=safeText(a.title,180),body=safeText(a.body,4000);if(!announcementId||!title||!body)continue;await repo.query(`INSERT INTO admin_announcements(announcement_id,shop_id,title,body,created_by,created_at) VALUES($1,$2,$3,$4,'backup_restore',$5) ON CONFLICT(announcement_id) DO NOTHING`,[announcementId,req.shop.shopId,title,body,a.createdAt||now()]);if(a.read===true)await repo.query(`INSERT INTO announcement_reads(announcement_id,shop_id,device_id,read_at) VALUES($1,$2,$3,$4) ON CONFLICT(announcement_id,shop_id,device_id) DO NOTHING`,[announcementId,req.shop.shopId,req.shopLicense.device_id,a.readAt||now()]);}
    }
    for(const op of ops){const r=await applySyncOperation(repo,req.shop.shopId,req.shopLicense.device_id,op);if(r.status==='applied')applied++;else if(r.status==='duplicate')duplicates++;else if(r.status==='conflict')conflicts++;}
    await repo.query(`INSERT INTO backup_restore_batches(shop_id,batch_id,device_id,manifest_hash,operation_count,accepted_count,duplicate_count,conflict_count) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[req.shop.shopId,b.batchId,req.shopLicense.device_id,hash,ops.length,applied,duplicates,conflicts]);
    return{status:200,body:{ok:true,applied,duplicates,conflicts,restored,manifestAccepted:true}};
  });sendResult(res,result);
}));

app.get('/',(req,res)=>res.sendFile(path.join(__dirname,'admin.html')));
app.get('/worker',(req,res)=>res.sendFile(path.join(__dirname,'index.html')));
app.get('/manager',(req,res)=>res.sendFile(path.join(__dirname,'manager.html')));
app.use((err,req,res,next)=>{if(res.headersSent)return next(err);const status=Number(err.status)||500;if(status>=500){const diagnostic={event:'request_error',method:req.method,path:String(req.originalUrl||req.url||'').split('?')[0],status,code:err.code?String(err.code).slice(0,32):undefined,table:err.table?String(err.table).slice(0,128):undefined,column:err.column?String(err.column).slice(0,128):undefined,constraint:err.constraint?String(err.constraint).slice(0,128):undefined,message:String(err.message||'unknown').slice(0,500)};console.error(JSON.stringify(diagnostic));}res.status(status).json({ok:false,message:status<500?err.message:'حدث خطأ داخلي في الخادم'});});

if(require.main===module) {
  if(!ADMIN_SECRET){console.error('Startup aborted: ADMIN_SECRET environment variable is required.');process.exitCode=1;}
  else Promise.all([ensureInventoryMinimumPriceColumn(),ensureIdempotencyRecordsTable(),ensureRecoveryRequestsTable(),ensureAppNotificationsTable(),ensureActivationRequestsTable(),ensureManagerRentalActorAuditTable(),ensureOperationalSyncSchema(),ensureAppChatMessagesTable(),ensureAdminAnnouncementsTables()]).then(()=>{
    const expiryTimer=setInterval(()=>Store.withTransaction(repo=>expirePendingActivationRequests(repo)).catch(e=>console.error('Activation expiry sweep failed:',e.message)),15000);
    expiryTimer.unref?.();app.listen(PORT,()=>console.log(`Server running on port ${PORT}`));
  }).catch(e=>{console.error('Startup aborted: required messaging/announcement/notification/activation schema is not ready:',e.message);process.exitCode=1;});
}
module.exports={app};
