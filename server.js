'use strict';

// Mustajer Candidate 5.0.1 — PostgreSQL repository-backed server (Stage B review).
// Repository-backed persistence; no mutable in-memory business state or snapshots.

const express = require('express');
const cors = require('cors');
const crypto = require('node:crypto');
const path = require('node:path');
const Store = require('./pg-store');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_SECRET = String(process.env.ADMIN_SECRET || '').trim();
const RECOVERY_CODE_TTL_MS = Math.max(1, Number(process.env.RECOVERY_CODE_TTL_MS) || 15 * 60 * 1000);
app.use(cors());
app.use(express.json({ limit: '5mb' }));

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const now = () => new Date();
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
function inventoryOut(r) { return { id:r.id, name:r.name, quantity:r.quantity, qty:r.quantity, total:r.quantity, available:r.available, price:Number(r.price) }; }
function movementOut(r) { return { id:r.id, rentalId:r.rental_id, amount:Number(r.amount), currency:r.currency, type:r.type,
  workerName:r.worker_name, cashBoxName:r.cash_box_name, customer:r.customer, receivedAt:iso(r.received_at), shiftId:r.shift_id }; }
function shiftOut(r) { return { shiftId:r.id, id:r.id, deviceId:r.device_id, workerName:r.worker_name, periodKey:r.period_key, openingCash:Number(r.opening_cash), openingCurrency:r.opening_currency, status:r.status, openedAt:iso(r.opened_at), closedAt:iso(r.closed_at), closingCash:r.closing_cash==null?null:Number(r.closing_cash), expiredAt:iso(r.expired_at) }; }
function maintenanceOut(r) { return { id:r.id, itemId:r.item_id, itemName:r.item_name, quantity:r.quantity, reason:r.reason, workerName:r.worker_name, shiftId:r.shift_id, status:r.status, decidedAt:iso(r.decided_at), decidedBy:r.decided_by, replacementAdded:r.replacement_added, createdAt:iso(r.created_at) }; }
function withdrawalOut(r) { return { id:r.id, shiftId:r.shift_id, amount:Number(r.amount), currency:r.currency, reason:r.reason, recipient:r.recipient, workerName:r.worker_name, status:r.status, decidedAt:iso(r.decided_at), decidedBy:r.decided_by, createdAt:iso(r.created_at) }; }
async function listShopMovements(repo, shopId) { const result=await repo.query('SELECT shop_id,id,rental_id,amount,currency,type,worker_name,cash_box_name,customer,received_at,shift_id FROM rental_wallet_movements WHERE shop_id=$1 ORDER BY received_at,id',[shopId]); return result.rows; }
function rentalOut(r, movements=[]) {
  if (!r) return null;
  const amount=Number(r.amount), customer=r.customer || '', itemName=r.item_name;
  return { id:r.id, rentalId:r.id, itemId:r.item_id, itemName, equipmentName:itemName,
    quantity:r.quantity, billingMode:r.billing_mode, duration:Number(r.duration), unitPrice:Number(r.unit_price),
    amount, advanceAmount:amount, grossTotal:Number(r.gross_amount ?? r.amount), discountType:r.discount_type,
    discountAmount:r.discount_amount==null?null:Number(r.discount_amount), dailyDiscountAmount:r.daily_discount_amount==null?null:Number(r.daily_discount_amount),
    fixedDiscountAmount:r.fixed_discount_amount==null?null:Number(r.fixed_discount_amount), discountTotal:r.discount_total==null?null:Number(r.discount_total),
    halfDayAdjustment:r.half_day_adjustment==null?null:Number(r.half_day_adjustment), customer, clientName:customer, customerName:customer,
    customerPhone:r.customer_phone, guarantee:r.guarantee, startDate:r.start_date, endDate:r.end_date,
    startTime:r.start_time, endTime:r.end_time, currency:r.currency, depositAmount:r.deposit_amount==null?null:Number(r.deposit_amount),
    exchangeRate:r.exchange_rate==null?null:Number(r.exchange_rate), accountStatus:r.account_status, accountedAt:iso(r.accounted_at),
    accountedBy:r.accounted_by, equipmentReturned:r.equipment_returned, returnedAt:iso(r.returned_at), returnedBy:r.returned_by,
    returnInventoryApplied:r.return_inventory_applied, closedAt:iso(r.closed_at), status:r.status, cashBox:r.cash_box,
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
  const key=String(req.headers['idempotency-key']||'').trim();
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
  const key=String(req.headers['idempotency-key']||'').trim();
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
  offset=0; do { page=await repo.listPendingRecoveries({limit:500,offset}); recoveries.push(...page); offset+=page.length; } while(page.length);
  const byShop=new Map(); for(const l of licenses){ const a=byShop.get(l.shop_id)||[]; a.push(licenseOut(l)); byShop.set(l.shop_id,a); }
  const output=shops.map(row=>{const s=shopOut(row);return {...s,expired:subscriptionStatus(s).expired,subscription:subscriptionStatus(s),licenses:byShop.get(s.shopId)||[]};});
  return {ok:true,totalSoldShops:shops.length,shops:output,pendingRecoveryRequests:recoveries.filter(x=>x.status==='pending_admin_code').map(recoveryOut)};
}
app.get(['/admin/shops','/api/admin/shops'],requireAdmin,asyncRoute(async(req,res)=>res.json(await Store.read(adminOverview))));
app.get(['/admin/overview','/api/admin/overview'],requireAdmin,asyncRoute(async(req,res)=>res.json(await Store.read(adminOverview))));

// Create shop: caller-supplied stable shopId is mandatory. PK + transaction protect retries.
app.post(['/admin/shops','/api/admin/shops'],requireAdmin,asyncRoute(async(req,res)=>{
  const b=req.body||{}, shopId=String(b.shopId||'').trim();
  if(!shopId) return res.status(400).json({ok:false,message:'معرف المحل shopId مطلوب'});
  if(!b.shopName||!String(b.shopName).trim()) return res.status(400).json({ok:false,message:'اسم المحل مطلوب'});
  const plan=['free','months','days'].includes(b.planType)?b.planType:'months', at=now().toISOString();
  const shop={shopId,shopName:String(b.shopName).trim(),logoData:typeof b.logoData==='string'&&b.logoData.trim()?b.logoData.trim():null,
    maxDevices:Math.max(1,Number(b.maxDevices)||2),planType:plan,months:plan==='months'?Math.max(1,Number(b.months)||1):null,
    days:plan==='days'?Number(b.days):null,subscriptionPrice:plan==='free'?0:Math.max(0,Number(b.subscriptionPrice)||0),
    subscriptionCurrency:plan==='free'?null:normCurrency(b.subscriptionCurrency),expiresAt:expiry({planType:plan,months:b.months,days:b.days}),active:true,createdAt:at,updatedAt:at};
  const result=await Store.withTransaction(async repo=>{
    const idemKey=String(req.headers['idempotency-key']||'').trim();
    const requestHash=sha256(JSON.stringify(b));
    if(idemKey){
      const prior=await repo.getIdempotency(shopId,'shop-create',idemKey,{forUpdate:true});
      if(prior){
        if(prior.request_hash!==requestHash)return{status:409,body:{ok:false,message:'تم استخدام مفتاح منع التكرار مع بيانات طلب مختلفة'}};
        if(prior.status==='completed')return{status:prior.response_status||200,body:prior.response_body||{ok:true}};
        return{status:409,body:{ok:false,message:'الطلب قيد المعالجة'}};
      }
    }
    const inserted=await repo.insertShop(shop);
    if(!inserted){ const existing=shopOut(await repo.getShop(shopId));
      const same=existing&&['shopName','logoData','maxDevices','planType','months','days','subscriptionPrice','subscriptionCurrency'].every(k=>String(existing[k]??'')===String(shop[k]??''));
      return same?{status:200,body:{ok:true,shop:existing,verificationCode:'••••',role:String(b.role)==='worker'?'worker':'manager',message:'المحل موجود مسبقاً؛ إذا فُقد كود الترخيص فعلى الإدارة تجديده'}}:{status:409,body:{ok:false,message:'معرف المحل مستخدم ببيانات مختلفة'}};
    }
    await repo.putSettings(shopId,{branding:{},rules:{}}); // invoice sequence is created lazily by the first rental; first invoice remains 1
    const code=generateSixDigitCode(), role=b.role==='worker'?'worker':'manager';
    const initialDeviceId=String(b.deviceId||'').trim()||null;
    const license=await repo.insertLicense(shopId,{id:generateId('lic'),verificationCodeHash:sha256(code),role,deviceId:initialDeviceId,active:true,createdAt:at,activatedAt:initialDeviceId?at:null});
    if(!license) throw new Error('تعذر إنشاء ترخيص المحل');
    const body={ok:true,shop,verificationCode:code,role};
    if(idemKey){await repo.insertIdempotencyInProgress(shopId,'shop-create',idemKey,requestHash);await repo.completeIdempotency(shopId,'shop-create',idemKey,requestHash,201,body);}
    return {status:201,body};
  }); sendResult(res,result);
}));

app.patch(['/admin/shops/:shopId/status','/api/admin/shops/:shopId/status'],requireAdmin,asyncRoute(async(req,res)=>{
  const shopId=req.params.shopId; if(typeof req.body.active!=='boolean') return res.status(400).json({ok:false,message:'قيمة active يجب أن تكون true أو false'});
  const result=await idempotent(req,shopId,'shop-status',async repo=>{const s=await repo.getShop(shopId);if(!s)return{status:404,body:{ok:false,message:'المحل غير موجود'}};const u=await repo.updateShop(shopId,{active:req.body.active,updatedAt:now()});return{status:200,body:{ok:true,shop:shopOut(u)}};});sendResult(res,result);
}));
app.patch(['/admin/shops/:shopId/reset-device','/api/admin/shops/:shopId/reset-device'],requireAdmin,asyncRoute(async(req,res)=>{
  const shopId=req.params.shopId;const result=await idempotent(req,shopId,'reset-device',async repo=>{const s=await repo.getShop(shopId);if(!s)return{status:404,body:{ok:false,message:'المحل غير موجود'}};const ls=await repo.listLicenses(shopId);let count=0;for(const l of ls){if(l.device_id||l.activated_at)count++;await repo.updateLicense(shopId,l.id,{deviceId:null,activatedAt:null,updatedAt:now()});}return{status:200,body:{ok:true,shopId,resetCount:count,message:'تم فك ارتباط الأجهزة من تراخيص المحل'}};});sendResult(res,result);
}));
app.delete(['/admin/shops/:shopId','/api/admin/shops/:shopId'],requireAdmin,asyncRoute(async(req,res)=>{
  const result=await Store.withTransaction(async repo=>{const s=await repo.getShop(req.params.shopId);if(!s)return{status:200,body:{ok:true,alreadyDeleted:true,message:'المحل محذوف مسبقاً'}};if(String(req.body?.confirmShopName||'')!==String(s.shop_name))return{status:409,body:{ok:false,message:'اسم المحل للتأكيد غير مطابق'}};await repo.deleteShopCascade(req.params.shopId);return{status:200,body:{ok:true,message:'تم حذف المحل'}};});sendResult(res,result);
}));

app.delete(['/admin/shops/:shopId/data','/api/admin/shops/:shopId/data'],requireAdmin,asyncRoute(async(req,res)=>{const shopId=req.params.shopId;const result=await idempotent(req,shopId,'shop-data-delete',async repo=>{const shop=await repo.getShop(shopId);if(!shop)return{status:404,body:{ok:false,message:'المحل غير موجود'}};if(String(req.body?.confirmShopName||'')!==String(shop.shop_name))return{status:409,body:{ok:false,message:'اسم المحل للتأكيد غير مطابق'}};await repo.query('DELETE FROM rental_wallet_movements WHERE shop_id=$1',[shopId]);await repo.query('DELETE FROM maintenance_reports WHERE shop_id=$1',[shopId]);await repo.query('DELETE FROM withdrawals WHERE shop_id=$1',[shopId]);await repo.query('DELETE FROM rentals WHERE shop_id=$1',[shopId]);await repo.query('DELETE FROM shifts WHERE shop_id=$1',[shopId]);await repo.query('DELETE FROM inventory_items WHERE shop_id=$1',[shopId]);await repo.query('DELETE FROM shop_sequences WHERE shop_id=$1',[shopId]);return{status:200,body:{ok:true,message:'تم مسح بيانات المحل التشغيلية مع الإبقاء على حسابه وترخيصه'}};});sendResult(res,result);}));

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
  const code=String(req.body?.code||'').trim(),deviceId=String(req.body?.deviceId||'').trim(),requestedRole=String(req.body?.role||'').trim();
  if(!code||!deviceId||!['manager','worker'].includes(requestedRole))return res.status(400).json({ok:false,message:'كود التفعيل ومعرّف الجهاز ونوع التطبيق مطلوبة'});
  const license=await Store.read(r=>r.findLicenseByCodeHash(sha256(code)));
  if(!license)return res.status(403).json({ok:false,reason:'invalid_code',message:'كود التفعيل غير صحيح'});
  if(license.role!==requestedRole)return res.status(403).json({ok:false,reason:'role_mismatch',message:requestedRole==='manager'?'هذا الكود مخصص للعامل ولا يصلح لتفعيل تطبيق المدير':'هذا الكود مخصص للمدير ولا يصلح لتفعيل تطبيق العامل'});
  if(!license.active)return res.status(403).json({ok:false,reason:'license_inactive',message:'كود التفعيل موقوف من الإدارة'});
  const result=await idempotent(req,license.shop_id,'activate-device',async repo=>{
    const l=await repo.getLicense(license.shop_id,license.id),s=shopOut(await repo.getShop(license.shop_id));
    if(!l||!l.active)return{status:403,body:{ok:false,reason:'license_inactive',message:'كود التفعيل موقوف من الإدارة'}};
    if(l.role!==requestedRole)return{status:403,body:{ok:false,reason:'role_mismatch',message:'نوع كود التفعيل لا يطابق التطبيق'}};
    if(!s||!s.active)return{status:403,body:{ok:false,reason:'shop_inactive',message:'المحل موقوف من الإدارة'}};
    const sameRoleDevices=await repo.findLicensesByDeviceRole(deviceId,requestedRole);
    const otherRoleDevices=await repo.findLicensesByDeviceRole(deviceId,requestedRole==='manager'?'worker':'manager');
    if([...sameRoleDevices,...otherRoleDevices].some(x=>x.active&&x.device_id===deviceId&&x.shop_id!==s.shopId))return{status:403,body:{ok:false,reason:'device_other_shop',message:'هذا الجهاز مرتبط بمحل آخر. اطلب من الإدارة فك ارتباط الجهاز أولاً'}};
    if(l.device_id&&l.device_id!==deviceId)return{status:403,body:{ok:false,reason:'device_bound',message:'كود التفعيل مرتبط بجهاز آخر'}};
    const updated=l.device_id?l:await repo.updateLicense(s.shopId,l.id,{deviceId,activatedAt:now(),updatedAt:now()});
    const sub=subscriptionStatus(s);return{status:200,body:{ok:true,activated:true,shopId:s.shopId,shopName:s.shopName,logoData:s.logoData||null,planType:s.planType,expiresAt:s.expiresAt,subscription:sub,settlementOnly:!sub.active,role:l.role,deviceId:updated.device_id||deviceId}};
  });sendResult(res,result);
}));
app.post(['/auth/verify-device','/api/auth/verify-device'],asyncRoute(async(req,res)=>{
  const {deviceId,shopId}=req.body||{};if(!deviceId)return res.status(400).json({ok:false,valid:false,message:'معرف الجهاز مطلوب'});const l=await Store.read(async r=>{const found=shopId?await r.findLicenseByDeviceAndId(deviceId,req.body.licenseId||''):null;return found;});
  let license=l;if(!license){const matches=await Store.read(r=>r.findLicensesByDeviceRole(deviceId,'manager'));const workers=await Store.read(r=>r.findLicensesByDeviceRole(deviceId,'worker'));license=[...matches,...workers].find(x=>!shopId||x.shop_id===shopId)||null;}
  const shop=license?shopOut(await Store.read(r=>r.getShop(license.shop_id))):null;if(!license||!license.active||!shop||!shop.active)return res.status(403).json({ok:false,valid:false,message:'الجهاز غير مفعّل أو تم إيقاف الترخيص'});const sub=subscriptionStatus(shop);res.json({ok:true,valid:true,shopId:shop.shopId,shopName:shop.shopName,logoData:shop.logoData||null,planType:shop.planType,expiresAt:shop.expiresAt,subscription:sub,settlementOnly:!sub.active,role:license.role});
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
async function authenticateShop(req,res,next){try{const shopId=String(req.params.shopId||'').trim(),deviceId=String(req.headers['x-device-id']||'').trim();if(!shopId)return res.status(400).json({ok:false,message:'معرف المحل مطلوب'});if(!deviceId)return res.status(401).json({ok:false,message:'معرف الجهاز x-device-id مطلوب'});const result=await Store.read(async repo=>({shop:shopOut(await repo.getShop(shopId)),licenses:await repo.listLicenses(shopId)}));const license=result.licenses.find(x=>x.device_id===deviceId&&x.active);if(!result.shop||!result.shop.active)return res.status(403).json({ok:false,message:'المحل غير موجود أو موقوف'});if(!license)return res.status(403).json({ok:false,message:'هذا الجهاز غير مرتبط بترخيص مفعّل لهذا المحل'});req.shop=result.shop;req.shopLicense=license;req.subscriptionStatus=subscriptionStatus(result.shop);req.settlementOnly=!req.subscriptionStatus.active;next();}catch(e){next(e);}}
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

app.get('/api/shop/:shopId/bootstrap',...shopAuth,asyncRoute(async(req,res)=>{const data=await Store.read(async repo=>({settings:await repo.getSettings(req.shop.shopId),credentials:await repo.getSecurityCredentials(req.shop.shopId),inventory:await repo.listInventory(req.shop.shopId),rentals:await repo.listRentals(req.shop.shopId),movements:await listShopMovements(repo,req.shop.shopId),maintenance:await repo.listMaintenanceReports(req.shop.shopId),withdrawals:await repo.listWithdrawals(req.shop.shopId),shifts:await repo.listShifts(req.shop.shopId,{deviceId:req.shopLicense.device_id})}));const settings=data.settings||{branding:{},rules:{}};const branding={shopName:req.shop.shopName,logoBase64:req.shop.logoData||null,...settings.branding};const byRental=new Map();for(const m of data.movements){const a=byRental.get(m.rental_id)||[];a.push(movementOut(m));byRental.set(m.rental_id,a);}const rentals=data.rentals.map(r=>rentalOut(r,byRental.get(r.id)||[]));res.json({ok:true,shopId:req.shop.shopId,subscription:{...req.subscriptionStatus,settlementOnly:req.settlementOnly,planType:req.shop.planType,expiresAt:req.shop.expiresAt||null},branding,rules:publicRules(settings.rules,data.credentials),inventory:data.inventory.map(inventoryOut),rentals,maintenanceReports:data.maintenance.map(maintenanceOut),withdrawals:data.withdrawals.map(withdrawalOut),shifts:data.shifts.map(shiftOut)});}));
app.get('/api/shop/:shopId/rentals',...shopAuth,asyncRoute(async(req,res)=>{const data=await Store.read(async repo=>({rows:await repo.listRentals(req.shop.shopId),movements:await listShopMovements(repo,req.shop.shopId)}));const month=String(req.query.month||''),q=String(req.query.customer||'').toLocaleLowerCase(),status=String(req.query.status||'');const byRental=new Map();for(const m of data.movements){const a=byRental.get(m.rental_id)||[];a.push(movementOut(m));byRental.set(m.rental_id,a);}const rentals=data.rows.filter(r=>(!month||String(r.created_at).slice(0,7)===month)&&(!q||String(r.customer||'').toLocaleLowerCase().includes(q))&&(!status||r.status===status)).map(r=>rentalOut(r,byRental.get(r.id)||[]));res.json({ok:true,shopId:req.shop.shopId,subscription:{...req.subscriptionStatus,settlementOnly:req.settlementOnly},rentals});}));
app.put('/api/shop/:shopId/inventory',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{if(!Array.isArray(req.body.items))return res.status(400).json({ok:false,message:'قائمة items مطلوبة'});const result=await idempotent(req,req.shop.shopId,'inventory-replace',async repo=>{const prior=await repo.listInventory(req.shop.shopId),incoming=req.body.items.map((x,i)=>({id:String(x.id||x.itemId||`item_${i+1}`),name:String(x.name||x.itemName||'').trim(),quantity:Math.max(0,Number(x.quantity??x.qty??x.total)||0),available:Math.max(0,Math.min(Math.max(0,Number(x.quantity??x.qty??x.total)||0),Number(x.available??x.quantity??x.qty??x.total)||0)),price:Math.max(0,Number(x.price??x.dailyPrice)||0)}));for(const item of incoming)await repo.upsertInventoryItem(req.shop.shopId,item);for(const old of prior)if(!incoming.some(x=>x.id===old.id))await repo.deleteInventoryItem(req.shop.shopId,old.id);const items=(await repo.listInventory(req.shop.shopId)).map(inventoryOut);return{status:200,body:{ok:true,items,inventory:items}};});sendResult(res,result);}));
app.post('/api/shop/:shopId/rentals',...shopAuth,asyncRoute(async(req,res)=>{const p=req.body.rental||req.body,action=String(p.action||req.body.action||'create').toLowerCase(),shopId=req.shop.shopId;if(req.settlementOnly&&action!=='close')return res.status(403).json({ok:false,message:'انتهت مدة اشتراك المحل - يمكنك فقط إغلاق حسابات الزبائن القديمة، ولا يمكنك فتح إيجار جديد',subscription:req.subscriptionStatus,settlementOnly:true});if(!['create','close','update','account','return','settle'].includes(action))return res.status(400).json({ok:false,message:'نوع العملية غير صحيح'});const rentalId=String(p.rentalId||p.id||'').trim();const result=await idempotent(req,shopId,`rental-${action}`,async repo=>{if(action==='close'){if(!rentalId)return{status:400,body:{ok:false,message:'معرف الإيجار مطلوب للإغلاق'}};const old=await repo.getRental(shopId,rentalId);if(!old)return{status:404,body:{ok:false,message:'الإيجار غير موجود'}};if(old.status!=='closed'){const item=await repo.getInventoryItem(shopId,old.item_id);if(item)await repo.upsertInventoryItem(shopId,{id:item.id,name:item.name,quantity:item.quantity,available:Math.min(item.quantity,item.available+old.quantity),price:item.price});await repo.upsertRental(shopId,{...rentalOut(old),id:old.id,status:'closed',closedAt:p.closedAt||now(),invoiceNumber:old.invoice_number});}const inv=(await repo.listInventory(shopId)).map(inventoryOut);return{status:200,body:{ok:true,rental:rentalOut(await repo.getRental(shopId,rentalId)),inventory:inv}};}
    const id=String(p.id||p.rentalId||generateId('rental')),itemId=String(p.itemId||''),quantity=Math.max(1,Number(p.quantity??p.qty)||1);if(!itemId)return{status:400,body:{ok:false,message:'معرف المعدة itemId مطلوب'}};const existing=await repo.getRental(shopId,id);if(action==='create'&&existing)return{status:200,body:{ok:true,rental:rentalOut(existing),inventory:(await repo.listInventory(shopId)).map(inventoryOut),duplicate:true}};const item=await repo.getInventoryItem(shopId,itemId);if(!item)return{status:404,body:{ok:false,message:'المعدة غير موجودة في المخزون'}};if(action==='create'&&item.available<quantity)return{status:400,body:{ok:false,message:'الكمية المتاحة غير كافية'}};const movements=Array.isArray(p.walletMovements)?p.walletMovements:[],operationShiftId=String(p.operationShiftId||p.shiftId||'').trim(),preparedMovements=[];for(const m of movements){if(!m||!m.id)continue;const shiftId=String(m.shiftId||operationShiftId).trim();if(!shiftId)return{status:409,body:{ok:false,message:'لا يمكن حفظ حركة المحفظة دون وردية مرتبطة'}};const shift=await repo.getShift(shopId,shiftId);if(!shift)return{status:409,body:{ok:false,message:'الوردية المرتبطة بحركة المحفظة غير موجودة في هذا المحل'}};preparedMovements.push({source:m,shiftId});}const allocated=action==='create'?await repo.allocateInvoiceNumber(shopId):(existing?.invoice_number||p.invoiceNumber);const customer=String(p.customer??p.clientName??p.customerName??existing?.customer??'');const amount=Math.max(0,Number(p.amount??p.advanceAmount??p.grossTotal??existing?.amount)||0);const rental={...p,id,itemId,itemName:String(p.itemName??p.equipmentName??existing?.item_name??item.name),quantity,customer,amount,status:p.status||existing?.status||'active',createdAt:p.createdAt||existing?.created_at||now(),invoiceNumber:allocated};if(action==='create')await repo.upsertInventoryItem(shopId,{id:item.id,name:item.name,quantity:item.quantity,available:item.available-quantity,price:item.price});await repo.upsertRental(shopId,rental);for(const entry of preparedMovements){const m=entry.source;await repo.upsertWalletMovement(shopId,{id:String(m.id),rentalId:id,amount:Number(m.amount)||0,currency:normCurrency(m.currency),type:m.type==='settlement'?'settlement':'advance',workerName:m.workerName||null,cashBoxName:m.cashBoxName||null,customer:m.customer||customer,receivedAt:m.receivedAt||now(),shiftId:entry.shiftId});}const saved=await repo.getRental(shopId,id),savedMoves=await repo.listWalletMovements(shopId,id);return{status:action==='create'?201:200,body:{ok:true,rental:rentalOut(saved,savedMoves.map(movementOut)),inventory:(await repo.listInventory(shopId)).map(inventoryOut)}};});sendResult(res,result); }));

// Shift persistence used by the existing worker interface.
app.post('/api/shop/:shopId/shifts/open',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{const b=req.body||{},shopId=req.shop.shopId,shiftId=String(b.shiftId||'').trim(),deviceId=req.shopLicense.device_id;if(!shiftId)return res.status(400).json({ok:false,message:'معرف الوردية مطلوب'});const result=await idempotent(req,shopId,'shift-open',async repo=>{const old=await repo.getShift(shopId,shiftId);if(old)return{status:old.device_id===deviceId?200:409,body:old.device_id===deviceId?{ok:true,shift:shiftOut(old)}:{ok:false,message:'معرف الوردية مستخدم لجهاز آخر'}};const open=await repo.findOpenShift(shopId,deviceId,String(b.periodKey||''));if(open)return{status:409,body:{ok:false,message:'توجد وردية مفتوحة لهذا الجهاز والفترة',shift:shiftOut(open)}};const saved=await repo.upsertShift(shopId,{id:shiftId,deviceId,workerName:String(b.workerName||''),periodKey:String(b.periodKey||''),openingCash:Number(b.openingCash)||0,openingCurrency:normCurrency(b.openingCurrency),status:'open',openedAt:b.openedAt||now()});return{status:201,body:{ok:true,shift:shiftOut(saved)}};});sendResult(res,result); }));
app.post('/api/shop/:shopId/shifts/:shiftId/close',...shopAuth,asyncRoute(async(req,res)=>{const result=await idempotent(req,req.shop.shopId,'shift-close',async repo=>{const old=await repo.getShift(req.shop.shopId,req.params.shiftId);if(!old)return{status:404,body:{ok:false,message:'الوردية غير موجودة'}};if(old.device_id!==req.shopLicense.device_id)return{status:403,body:{ok:false,message:'الوردية لا تخص هذا الجهاز'}};if(old.status!=='open')return{status:200,body:{ok:true,shift:shiftOut(old)}};const saved=await repo.upsertShift(req.shop.shopId,{id:old.id,deviceId:old.device_id,workerName:old.worker_name,periodKey:old.period_key,openingCash:old.opening_cash,openingCurrency:old.opening_currency,status:'closed',openedAt:old.opened_at,closedAt:now(),closingCash:Math.max(0,Number(req.body.closingCash)||0),expiredAt:old.expired_at});return{status:200,body:{ok:true,shift:shiftOut(saved)}};});sendResult(res,result); }));

// Maintenance reports and withdrawals are persisted in their dedicated tables, never in rules JSONB.
app.post('/api/shop/:shopId/maintenance',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{const b=req.body||{},shopId=req.shop.shopId;const result=await idempotent(req,shopId,'maintenance-create',async repo=>{const item=await repo.getInventoryItem(shopId,String(b.itemId||''));if(!item)return{status:404,body:{ok:false,message:'المعدة غير موجودة'}};const quantity=Math.max(1,Number(b.quantity)||1);if(item.available<quantity)return{status:409,body:{ok:false,message:'الكمية المتاحة غير كافية'}};const shift=await repo.getShift(shopId,String(b.shiftId||''));if(!shift||shift.device_id!==req.shopLicense.device_id||shift.status!=='open')return{status:409,body:{ok:false,message:'الوردية غير موجودة أو غير مفتوحة لهذا الجهاز'}};const id=generateId('maint');await repo.upsertInventoryItem(shopId,{id:item.id,name:item.name,quantity:item.quantity,available:item.available-quantity,price:item.price});const saved=await repo.upsertMaintenanceReport(shopId,{id,itemId:item.id,itemName:item.name,quantity,reason:String(b.reason||''),workerName:String(b.workerName||shift.worker_name),shiftId:shift.id,status:'pending',createdAt:now()});return{status:201,body:{ok:true,report:maintenanceOut(saved)}};});sendResult(res,result); }));
app.post('/api/shop/:shopId/maintenance/:id/decision',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{const result=await idempotent(req,req.shop.shopId,'maintenance-decision',async repo=>{const rows=await repo.listMaintenanceReports(req.shop.shopId),old=rows.find(x=>x.id===req.params.id);if(!old)return{status:404,body:{ok:false,message:'تقرير الصيانة غير موجود'}};if(old.status!=='pending')return{status:200,body:{ok:true,report:maintenanceOut(old)}};const approve=req.body.decision==='approve_replacement';if(!approve&&req.body.decision!=='reject')return{status:400,body:{ok:false,message:'قرار الصيانة غير صحيح'}};let replacementAdded=false;if(approve){const item=await repo.getInventoryItem(req.shop.shopId,old.item_id);if(item){await repo.upsertInventoryItem(req.shop.shopId,{id:item.id,name:item.name,quantity:item.quantity+old.quantity,available:item.available+old.quantity,price:item.price});replacementAdded=true;}}const saved=await repo.upsertMaintenanceReport(req.shop.shopId,{id:old.id,itemId:old.item_id,itemName:old.item_name,quantity:old.quantity,reason:old.reason,workerName:old.worker_name,shiftId:old.shift_id,status:approve?'replacement_approved':'rejected',decidedAt:now(),decidedBy:req.shopLicense.device_id,replacementAdded,createdAt:old.created_at});return{status:200,body:{ok:true,report:maintenanceOut(saved)}};});sendResult(res,result); }));
app.post('/api/shop/:shopId/withdrawals',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{const b=req.body||{},shopId=req.shop.shopId;const result=await idempotent(req,shopId,'withdrawal-create',async repo=>{const shift=await repo.getShift(shopId,String(b.shiftId||''));if(!shift||shift.device_id!==req.shopLicense.device_id||shift.status!=='open')return{status:409,body:{ok:false,message:'الوردية غير موجودة أو غير مفتوحة لهذا الجهاز'}};const amount=Number(b.amount);if(!Number.isFinite(amount)||amount<0)return{status:400,body:{ok:false,message:'مبلغ السحبية غير صحيح'}};const saved=await repo.upsertWithdrawal(shopId,{id:generateId('wd'),shiftId:shift.id,amount,currency:normCurrency(b.currency),reason:String(b.reason||''),recipient:String(b.recipient||''),workerName:String(b.workerName||shift.worker_name),status:'pending',createdAt:now()});return{status:201,body:{ok:true,withdrawal:withdrawalOut(saved)}};});sendResult(res,result); }));
app.post('/api/shop/:shopId/withdrawals/:id/decision',...shopAuth,requireActiveSubscription,asyncRoute(async(req,res)=>{const result=await idempotent(req,req.shop.shopId,'withdrawal-decision',async repo=>{const rows=await repo.listWithdrawals(req.shop.shopId),old=rows.find(x=>x.id===req.params.id);if(!old)return{status:404,body:{ok:false,message:'السحبية غير موجودة'}};if(old.status!=='pending')return{status:200,body:{ok:true,withdrawal:withdrawalOut(old)}};if(!['approve','reject'].includes(req.body.decision))return{status:400,body:{ok:false,message:'قرار السحبية غير صحيح'}};const saved=await repo.upsertWithdrawal(req.shop.shopId,{id:old.id,shiftId:old.shift_id,amount:old.amount,currency:old.currency,reason:old.reason,recipient:old.recipient,workerName:old.worker_name,status:req.body.decision==='approve'?'approved':'rejected',decidedAt:now(),decidedBy:req.shopLicense.device_id,createdAt:old.created_at});return{status:200,body:{ok:true,withdrawal:withdrawalOut(saved)}};});sendResult(res,result); }));

app.get('/api/shop/:shopId/settings',...shopAuth,asyncRoute(async(req,res)=>{const data=await Store.read(async repo=>({settings:await repo.getSettings(req.shop.shopId),credentials:await repo.getSecurityCredentials(req.shop.shopId)}));const s=data.settings;res.json({ok:true,branding:{shopName:req.shop.shopName,logoBase64:req.shop.logoData||null,...(s?.branding||{})},rules:publicRules(s?.rules,data.credentials)});}));
app.put('/api/shop/:shopId/settings',...shopAuth,asyncRoute(async(req,res)=>{const result=await idempotent(req,req.shop.shopId,'settings-update',async repo=>{const old=await repo.getSettings(req.shop.shopId)||{branding:{},rules:{}},oldCredentials=await repo.getSecurityCredentials(req.shop.shopId);const body=req.body||{},branding=body.branding&&typeof body.branding==='object'?{...old.branding,...body.branding}:old.branding,incomingRules=body.rules&&typeof body.rules==='object'?{...body.rules}:null;let rules=old.rules||{};if(incomingRules){const credentialKeys=['pinRecoveryHash','pinRecoverySalt','pinRecoveryExpiresAt','pinRecoveryFailedAttempts','pinRecoveryMaxAttempts','pinRecoveryLockedUntil'];const credentialPatch={};for(const k of credentialKeys)if(Object.prototype.hasOwnProperty.call(incomingRules,k)){credentialPatch[k]=incomingRules[k];delete incomingRules[k];}rules={...rules,...incomingRules};if(Object.keys(credentialPatch).length){await repo.putSecurityCredentials(req.shop.shopId,{workerPinRecoveryHash:credentialPatch.pinRecoveryHash??oldCredentials?.worker_pin_recovery_hash??null,workerPinRecoverySalt:credentialPatch.pinRecoverySalt??oldCredentials?.worker_pin_recovery_salt??null,recoveryExpiresAt:credentialPatch.pinRecoveryExpiresAt??oldCredentials?.recovery_expires_at??null,failedAttempts:credentialPatch.pinRecoveryFailedAttempts??oldCredentials?.failed_attempts??0,maxAttempts:credentialPatch.pinRecoveryMaxAttempts??oldCredentials?.max_attempts??5,lockedUntil:credentialPatch.pinRecoveryLockedUntil??oldCredentials?.locked_until??null,updatedAt:now()});}}const cleanBranding={...branding};if(typeof cleanBranding.shopName==='string'&&cleanBranding.shopName.trim()){await repo.updateShop(req.shop.shopId,{shopName:cleanBranding.shopName.trim(),updatedAt:now()});cleanBranding.shopName=cleanBranding.shopName.trim();}const saved=await repo.putSettings(req.shop.shopId,{branding:cleanBranding,rules});const credentials=await repo.getSecurityCredentials(req.shop.shopId);return{status:200,body:{ok:true,branding:{shopName:cleanBranding.shopName||req.shop.shopName,logoBase64:req.shop.logoData||null,...(saved.branding||{})},rules:publicRules(saved.rules,credentials)}};});sendResult(res,result);}));

app.get('/',(req,res)=>res.sendFile(path.join(__dirname,'admin.html')));
app.get('/worker',(req,res)=>res.sendFile(path.join(__dirname,'index.html')));
app.get('/manager',(req,res)=>res.sendFile(path.join(__dirname,'manager.html')));
app.use((err,req,res,next)=>{if(res.headersSent)return next(err);const status=Number(err.status)||500;res.status(status).json({ok:false,message:status<500?err.message:'حدث خطأ داخلي في الخادم'});});

if(require.main===module) { if(!ADMIN_SECRET) { console.error('Startup aborted: ADMIN_SECRET environment variable is required.'); process.exitCode=1; } else { app.listen(PORT,()=>console.log(`Server running on port ${PORT}`)); } }
module.exports={app};
