const express = require('express');
const cors = require('cors');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'CHANGE_THIS_ADMIN_SECRET';

app.use(cors());
app.use(express.json({ limit: '5mb' }));

// تخزين مبدئي في الذاكرة (يربط بقاعدة بيانات دائمة لاحقاً عند الحاجة)
const db = {
  shops: [],            // { shopId, shopName, logoData, maxDevices, planType, months, days, expiresAt, active, createdAt, updatedAt }
  licenses: [],         // { code, shopId, role, deviceId, active, createdAt, activatedAt }
  recoveryRequests: []  // { requestId, shopId, deviceId, role, otpCode, status, createdAt, issuedAt, verifiedAt }
};

function generateSixDigitCode() {
  return String(crypto.randomInt(100000, 999999));
}

function generateId(prefix) {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function calculateSubscriptionExpiry({ planType = 'months', months = 1, days = null }) {
  if (planType === 'free') {
    return null;
  }

  const now = new Date();
  if (days !== null && days !== undefined && Number(days) > 0) {
    return new Date(now.getTime() + Number(days) * 24 * 60 * 60 * 1000).toISOString();
  }

  const monthsCount = Math.max(1, Number(months) || 1);
  const expiry = new Date(now);
  expiry.setMonth(expiry.getMonth() + monthsCount);
  return expiry.toISOString();
}

function isSubscriptionExpired(shop) {
  if (!shop || shop.planType === 'free' || !shop.expiresAt) {
    return false;
  }
  return Date.now() > new Date(shop.expiresAt).getTime();
}

function requireAdmin(req, res, next) {
  const key = req.headers['x-admin-key'];
  if (!key || key !== ADMIN_SECRET) {
    return res.status(401).json({ ok: false, message: 'غير مصرّح لك بالدخول كإدارة رسمية' });
  }
  next();
}

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'central-license-server', status: 'running' });
});

// ==========================================
// مسارات الإدارة الرسمية (أكواد، اشتراكات، هوية المحل، واستعادة كلمة المرور فقط)
// ==========================================

// 1. إنشاء محل جديد مع الاشتراك وتحديد الاسم والشعار وتوليد أول كود تحقق
app.post('/admin/shops', requireAdmin, (req, res) => {
  const {
    shopName,
    logoData = null,
    maxDevices = 2,
    role = 'manager',
    planType = 'months',
    months = 1,
    days = null
  } = req.body;

  if (!shopName || !shopName.trim()) {
    return res.status(400).json({ ok: false, message: 'اسم المحل مطلوب' });
  }

  const normalizedPlan = ['free', 'months', 'days'].includes(planType) ? planType : 'months';
  const expiresAt = calculateSubscriptionExpiry({ planType: normalizedPlan, months, days });
  const nowIso = new Date().toISOString();

  const shop = {
    shopId: generateId('shop'),
    shopName: shopName.trim(),
    logoData: typeof logoData === 'string' && logoData.trim() ? logoData.trim() : null,
    maxDevices: Math.max(1, Number(maxDevices) || 2),
    planType: normalizedPlan,
    months: normalizedPlan === 'months' ? Math.max(1, Number(months) || 1) : null,
    days: normalizedPlan === 'days' ? Number(days) : null,
    expiresAt,
    active: true,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  db.shops.push(shop);

  const code = generateSixDigitCode();
  const license = {
    code,
    shopId: shop.shopId,
    role: role === 'worker' ? 'worker' : 'manager',
    deviceId: null,
    active: true,
    createdAt: nowIso,
    activatedAt: null
  };
  db.licenses.push(license);

  res.status(201).json({
    ok: true,
    shop,
    verificationCode: code,
    role: license.role
  });
});

// 2. إضافة جهاز / توليد كود تحقق جديد لمحل موجود
app.post('/admin/licenses', requireAdmin, (req, res) => {
  const { shopId, role = 'worker' } = req.body;
  const shop = db.shops.find(s => s.shopId === shopId);
  if (!shop) {
    return res.status(404).json({ ok: false, message: 'المحل غير موجود' });
  }

  const activeBoundCount = db.licenses.filter(l => l.shopId === shopId && l.active && l.deviceId).length;
  if (activeBoundCount >= shop.maxDevices) {
    return res.status(400).json({ ok: false, message: 'تم الوصول للحد الأقصى للأجهزة المسموحة لهذا المحل' });
  }

  const code = generateSixDigitCode();
  const license = {
    code,
    shopId: shop.shopId,
    role: role === 'manager' ? 'manager' : 'worker',
    deviceId: null,
    active: true,
    createdAt: new Date().toISOString(),
    activatedAt: null
  };
  db.licenses.push(license);

  res.status(201).json({
    ok: true,
    shopName: shop.shopName,
    shopId: shop.shopId,
    verificationCode: code,
    role: license.role
  });
});

// 3. تحديث اسم المحل وصورة الشعار من الإدارة الأساسي (بدون تعديل الكود)
app.post('/admin/shops/branding', requireAdmin, (req, res) => {
  const { shopId, shopName, logoData } = req.body;
  const shop = db.shops.find(s => s.shopId === shopId);
  if (!shop) {
    return res.status(404).json({ ok: false, message: 'المحل غير موجود' });
  }

  if (typeof shopName === 'string' && shopName.trim()) {
    shop.shopName = shopName.trim();
  }
  if (typeof logoData === 'string') {
    shop.logoData = logoData.trim() || null;
  }
  shop.updatedAt = new Date().toISOString();

  res.json({
    ok: true,
    shop
  });
});

// 4. تحديد أو تجديد مدة الاشتراك (مجاني / أشهر / أيام)
app.post('/admin/subscriptions/set', requireAdmin, (req, res) => {
  const { shopId, planType = 'months', months = 1, days = null, active = true } = req.body;
  const shop = db.shops.find(s => s.shopId === shopId);
  if (!shop) {
    return res.status(404).json({ ok: false, message: 'المحل غير موجود' });
  }

  const normalizedPlan = ['free', 'months', 'days'].includes(planType) ? planType : 'months';
  shop.planType = normalizedPlan;
  shop.months = normalizedPlan === 'months' ? Math.max(1, Number(months) || 1) : null;
  shop.days = normalizedPlan === 'days' ? Number(days) : null;
  shop.expiresAt = calculateSubscriptionExpiry({ planType: normalizedPlan, months, days });
  shop.active = Boolean(active);
  shop.updatedAt = new Date().toISOString();

  res.json({
    ok: true,
    shop
  });
});

// 5. إيقاف أو تفعيل جهاز/كود
app.post('/admin/licenses/toggle', requireAdmin, (req, res) => {
  const { code, active } = req.body;
  const license = db.licenses.find(l => l.code === code);
  if (!license) {
    return res.status(404).json({ ok: false, message: 'كود التحقق غير موجود' });
  }
  license.active = Boolean(active);
  res.json({ ok: true, license });
});

// 6. توليد رمز جديد لطلب "نسيت كلمة المرور" (بأسلوب واتساب)
app.post('/admin/recovery/issue', requireAdmin, (req, res) => {
  const { requestId } = req.body;
  const reqItem = db.recoveryRequests.find(r => r.requestId === requestId);
  if (!reqItem) {
    return res.status(404).json({ ok: false, message: 'طلب الاستعادة غير موجود' });
  }

  const newOtp = generateSixDigitCode();
  reqItem.otpCode = newOtp;
  reqItem.status = 'code_issued';
  reqItem.issuedAt = new Date().toISOString();

  res.json({
    ok: true,
    requestId: reqItem.requestId,
    recoveryCode: newOtp,
    status: reqItem.status
  });
});

// 7. عرض المحلات والأكواد وطلبات الاستعادة فقط (دون أي بيانات مبيعات)
app.get('/admin/overview', requireAdmin, (req, res) => {
  const totalSoldShops = db.shops.length;
  const data = db.shops.map(shop => ({
    ...shop,
    expired: isSubscriptionExpired(shop),
    licenses: db.licenses.filter(l => l.shopId === shop.shopId)
  }));

  res.json({
    ok: true,
    totalSoldShops,
    shops: data,
    pendingRecoveryRequests: db.recoveryRequests.filter(r => r.status === 'pending_admin_code')
  });
});

// ==========================================
// مسارات التطبيقات (التفعيل + فحص الجهاز + نسيت كلمة المرور)
// ==========================================

// 1. تفعيل التطبيق وربطه بالجهاز عند أول تشغيل
app.post('/auth/activate', (req, res) => {
  const { code, deviceId } = req.body;
  if (!code || !deviceId) {
    return res.status(400).json({ ok: false, message: 'كود التحقق ومعرّف الجهاز مطلوبان' });
  }

  const license = db.licenses.find(l => l.code === String(code).trim());
  if (!license || !license.active) {
    return res.status(403).json({ ok: false, message: 'كود التحقق غير صحيح أو موقوف' });
  }

  const shop = db.shops.find(s => s.shopId === license.shopId);
  if (!shop || !shop.active) {
    return res.status(403).json({ ok: false, message: 'حساب المحل غير نشط' });
  }

  if (isSubscriptionExpired(shop)) {
    return res.status(403).json({ ok: false, message: 'انتهت مدة اشتراك المحل، يرجى التواصل مع الإدارة الرسمية للتجديد' });
  }

  if (license.deviceId && license.deviceId !== deviceId) {
    return res.status(403).json({ ok: false, message: 'هذا الكود مرتبط بجهاز آخر ولا يمكن نقله' });
  }

  if (!license.deviceId) {
    license.deviceId = deviceId;
    license.activatedAt = new Date().toISOString();
  }

  res.json({
    ok: true,
    activated: true,
    shopId: shop.shopId,
    shopName: shop.shopName,
    logoData: shop.logoData || null,
    planType: shop.planType,
    expiresAt: shop.expiresAt,
    role: license.role,
    deviceId: license.deviceId
  });
});

// 2. التحقق من حالة الجهاز والهوية والاشتراك
app.post('/auth/verify-device', (req, res) => {
  const { deviceId, shopId } = req.body;
  const license = db.licenses.find(l => l.deviceId === deviceId && (!shopId || l.shopId === shopId));
  const shop = license ? db.shops.find(s => s.shopId === license.shopId) : null;

  if (!license || !license.active || !shop || !shop.active) {
    return res.status(403).json({ ok: false, valid: false, message: 'الجهاز غير مفعّل أو تم إيقاف الترخيص' });
  }

  if (isSubscriptionExpired(shop)) {
    return res.status(403).json({ ok: false, valid: false, message: 'انتهت مدة اشتراك المحل' });
  }

  res.json({
    ok: true,
    valid: true,
    shopId: shop.shopId,
    shopName: shop.shopName,
    logoData: shop.logoData || null,
    planType: shop.planType,
    expiresAt: shop.expiresAt,
    role: license.role
  });
});

// 3. طلب "نسيت كلمة المرور" من التطبيق
app.post('/auth/forgot-password/request', (req, res) => {
  const { shopId, deviceId, role = 'manager' } = req.body;
  if (!deviceId) {
    return res.status(400).json({ ok: false, message: 'معرّف الجهاز مطلوب' });
  }

  const requestItem = {
    requestId: generateId('rec'),
    shopId: shopId || null,
    deviceId,
    role,
    otpCode: null,
    status: 'pending_admin_code',
    createdAt: new Date().toISOString(),
    issuedAt: null,
    verifiedAt: null
  };
  db.recoveryRequests.push(requestItem);

  res.status(201).json({
    ok: true,
    requestId: requestItem.requestId,
    status: requestItem.status,
    message: 'تم إرسال طلب الاستعادة للإدارة الرسمية بانتظار إصدار الرمز الجديد'
  });
});

// 4. تأكيد رمز الاستعادة الصادر من الإدارة لإعادة ضبط كلمة السر/القفل
app.post('/auth/forgot-password/verify', (req, res) => {
  const { requestId, recoveryCode, deviceId } = req.body;
  const reqItem = db.recoveryRequests.find(r => r.requestId === requestId);

  if (!reqItem || reqItem.status !== 'code_issued') {
    return res.status(400).json({ ok: false, message: 'لم يتم إصدار رمز استعادة لهذا الطلب بعد' });
  }

  if (reqItem.deviceId !== deviceId || reqItem.otpCode !== String(recoveryCode).trim()) {
    return res.status(403).json({ ok: false, message: 'رمز الاستعادة أو بيانات الجهاز غير صحيحة' });
  }

  reqItem.status = 'verified';
  reqItem.verifiedAt = new Date().toISOString();

  res.json({
    ok: true,
    verified: true,
    message: 'تم التحقق بنجاح، يمكنك الآن تعيين كلمة مرور/قفل جديد'
  });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
