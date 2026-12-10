// server.js - وضع التسوية + مبلغ وعملة + تواريخ
// عند انتهاء الاشتراك: المدير يدخل ويشوف الشهور الماضية ويسكر حساب قديم فقط
// لا يفتح إيجار جديد ولا يضيف معدات جديدة
// لا تنشر على Render ولا تدمج في main قبل الاختبار

const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'CHANGE_THIS_ADMIN_SECRET';

app.use(cors());
app.use(express.json({ limit: '5mb' }));

const db = {
  shops: [],
  licenses: [],
  recoveryRequests: [],
  shopData: Object.create(null)
};

function generateSixDigitCode() {
  return String(crypto.randomInt(100000, 999999));
}

function generateId(prefix) {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function calculateSubscriptionExpiry({ planType = 'months', months = 1, days = null }) {
  if (planType === 'free') return null;

  const now = new Date();

  if (days !== null && days !== undefined && Number(days) > 0) {
    return new Date(
      now.getTime() + Number(days) * 24 * 60 * 60 * 1000
    ).toISOString();
  }

  const monthsCount = Math.max(1, Number(months) || 1);
  const expiry = new Date(now);
  expiry.setMonth(expiry.getMonth() + monthsCount);

  return expiry.toISOString();
}

function getSubscriptionStatus(shop) {
  if (!shop || !shop.active) {
    return {
      active: false,
      expired: false,
      remainingDays: 0,
      status: 'inactive'
    };
  }

  if (shop.planType === 'free' || !shop.expiresAt) {
    return {
      active: true,
      expired: false,
      remainingDays: null,
      status: 'active'
    };
  }

  const expiryTime = new Date(shop.expiresAt).getTime();

  if (!Number.isFinite(expiryTime)) {
    return {
      active: false,
      expired: true,
      remainingDays: 0,
      status: 'invalid_expiry'
    };
  }

  const remainingMs = expiryTime - Date.now();
  const expired = remainingMs <= 0;

  return {
    active: !expired,
    expired,
    remainingDays: expired
      ? 0
      : Math.ceil(remainingMs / (24 * 60 * 60 * 1000)),
    status: expired ? 'expired' : 'active'
  };
}

function isSubscriptionExpired(shop) {
  return getSubscriptionStatus(shop).expired;
}

function requireAdmin(req, res, next) {
  const key = req.headers['x-admin-secret'] || req.headers['x-admin-key'];

  if (!key || key !== ADMIN_SECRET) {
    return res.status(401).json({
      ok: false,
      message: 'غير مصرّح لك بالدخول كإدارة رسمية'
    });
  }

  next();
}

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    service: 'central-license-server',
    status: 'running'
  });
});

function buildAdminOverview() {
  const data = db.shops.map(shop => ({
    ...shop,
    expired: isSubscriptionExpired(shop),
    subscription: getSubscriptionStatus(shop),
    licenses: db.licenses.filter(l => l.shopId === shop.shopId)
  }));

  return {
    ok: true,
    totalSoldShops: db.shops.length,
    shops: data,
    pendingRecoveryRequests: db.recoveryRequests.filter(
      r => r.status === 'pending_admin_code'
    )
  };
}

app.get(['/admin/shops', '/api/admin/shops'], requireAdmin, (req, res) => {
  res.json(buildAdminOverview());
});

app.get(['/admin/overview', '/api/admin/overview'], requireAdmin, (req, res) => {
  res.json(buildAdminOverview());
});

const VALID_CURRENCIES = [
  'YER', 'SAR', 'USD', 'AED', 'KWD',
  'QAR', 'BHD', 'OMR', 'JOD', 'EGP'
];

function normCurrency(v, fallback) {
  return VALID_CURRENCIES.includes(String(v))
    ? String(v)
    : (fallback || 'YER');
}

// 1. إنشاء محل جديد
app.post(['/admin/shops', '/api/admin/shops'], requireAdmin, (req, res) => {
  const {
    shopName,
    logoData = null,
    maxDevices = 2,
    role = 'manager',
    planType = 'months',
    months = 1,
    days = null,
    subscriptionPrice = 0,
    subscriptionCurrency = 'YER'
  } = req.body;

  if (!shopName || !shopName.trim()) {
    return res.status(400).json({
      ok: false,
      message: 'اسم المحل مطلوب'
    });
  }

  const normalizedPlan = ['free', 'months', 'days'].includes(planType)
    ? planType
    : 'months';

  const normalizedPrice = normalizedPlan === 'free'
    ? 0
    : Math.max(0, Number(subscriptionPrice) || 0);

  const normalizedCurrency = normalizedPlan === 'free'
    ? null
    : normCurrency(subscriptionCurrency);

  const expiresAt = calculateSubscriptionExpiry({
    planType: normalizedPlan,
    months,
    days
  });

  const nowIso = new Date().toISOString();

  const shop = {
    shopId: generateId('shop'),
    shopName: shopName.trim(),
    logoData: typeof logoData === 'string' && logoData.trim()
      ? logoData.trim()
      : null,
    maxDevices: Math.max(1, Number(maxDevices) || 2),
    planType: normalizedPlan,
    months: normalizedPlan === 'months'
      ? Math.max(1, Number(months) || 1)
      : null,
    days: normalizedPlan === 'days' ? Number(days) : null,
    subscriptionPrice: normalizedPrice,
    subscriptionCurrency: normalizedCurrency,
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

// إيقاف أو تفعيل المحل دون تغيير بيانات الاشتراك.
app.patch(
  ['/admin/shops/:shopId/status', '/api/admin/shops/:shopId/status'],
  requireAdmin,
  (req, res) => {
    const shopId = String(req.params.shopId || '').trim();
    const shop = db.shops.find(s => s.shopId === shopId);

    if (!shop) {
      return res.status(404).json({
        ok: false,
        message: 'المحل غير موجود'
      });
    }

    shop.active = Boolean(req.body.active);
    shop.updatedAt = new Date().toISOString();

    res.json({ ok: true, shop });
  }
);

// فك ارتباط الأجهزة من تراخيص المحل دون حذف المحل أو بياناته.
app.patch(
  ['/admin/shops/:shopId/reset-device', '/api/admin/shops/:shopId/reset-device'],
  requireAdmin,
  (req, res) => {
    const shopId = String(req.params.shopId || '').trim();
    const shop = db.shops.find(s => s.shopId === shopId);

    if (!shop) {
      return res.status(404).json({
        ok: false,
        message: 'المحل غير موجود'
      });
    }

    let resetCount = 0;

    db.licenses.forEach(license => {
      if (license.shopId === shopId) {
        if (license.deviceId || license.activatedAt) {
          resetCount += 1;
        }
        license.deviceId = null;
        license.activatedAt = null;
      }
    });

    shop.updatedAt = new Date().toISOString();

    res.json({
      ok: true,
      shop,
      resetCount,
      message: 'تم فك ارتباط الأجهزة من تراخيص المحل'
    });
  }
);

// 2. كود جديد لجهاز إضافي
app.post(['/admin/licenses', '/api/admin/licenses'], requireAdmin, (req, res) => {
  const { shopId, role = 'worker' } = req.body;

  const shop = db.shops.find(s => s.shopId === shopId);

  if (!shop) {
    return res.status(404).json({
      ok: false,
      message: 'المحل غير موجود'
    });
  }

  const activeBoundCount = db.licenses.filter(
    l => l.shopId === shopId && l.active && l.deviceId
  ).length;

  if (activeBoundCount >= shop.maxDevices) {
    return res.status(400).json({
      ok: false,
      message: 'تم الوصول للحد الأقصى للأجهزة المسموحة لهذا المحل'
    });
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

// 3. اسم وشعار المحل
app.post(['/admin/shops/branding', '/api/admin/shops/branding'], requireAdmin, (req, res) => {
  const { shopId, shopName, logoData } = req.body;

  const shop = db.shops.find(s => s.shopId === shopId);

  if (!shop) {
    return res.status(404).json({
      ok: false,
      message: 'المحل غير موجود'
    });
  }

  if (typeof shopName === 'string' && shopName.trim()) {
    shop.shopName = shopName.trim();
  }

  if (typeof logoData === 'string') {
    shop.logoData = logoData.trim() || null;
  }

  shop.updatedAt = new Date().toISOString();

  res.json({ ok: true, shop });
});

// 4. تحديد أو تجديد الاشتراك + المبلغ والعملة
app.post(['/admin/subscriptions/set', '/api/admin/subscriptions/set'], requireAdmin, (req, res) => {
  const {
    shopId,
    planType = 'months',
    months = 1,
    days = null,
    active = true,
    subscriptionPrice = null,
    subscriptionCurrency = null,
    preserveExpiry = false
  } = req.body;

  const shop = db.shops.find(s => s.shopId === shopId);

  if (!shop) {
    return res.status(404).json({
      ok: false,
      message: 'المحل غير موجود'
    });
  }

  if (preserveExpiry === true) {
    shop.active = Boolean(active);
    shop.updatedAt = new Date().toISOString();

    return res.json({ ok: true, shop });
  }

  const normalizedPlan = ['free', 'months', 'days'].includes(planType)
    ? planType
    : 'months';

  shop.planType = normalizedPlan;

  shop.months = normalizedPlan === 'months'
    ? Math.max(1, Number(months) || 1)
    : null;

  shop.days = normalizedPlan === 'days' ? Number(days) : null;

  shop.expiresAt = calculateSubscriptionExpiry({
    planType: normalizedPlan,
    months,
    days
  });

  if (subscriptionPrice !== null && subscriptionPrice !== undefined) {
    shop.subscriptionPrice = normalizedPlan === 'free'
      ? 0
      : Math.max(0, Number(subscriptionPrice) || 0);
  }

  if (subscriptionCurrency) {
    shop.subscriptionCurrency = normalizedPlan === 'free'
      ? null
      : normCurrency(subscriptionCurrency, shop.subscriptionCurrency);
  }

  shop.active = Boolean(active);
  shop.updatedAt = new Date().toISOString();

  res.json({ ok: true, shop });
});

// 5. إيقاف أو تفعيل كود
app.post(['/admin/licenses/toggle', '/api/admin/licenses/toggle'], requireAdmin, (req, res) => {
  const { code, active } = req.body;

  const license = db.licenses.find(
    l => l.code === String(code).trim()
  );

  if (!license) {
    return res.status(404).json({
      ok: false,
      message: 'كود التحقق غير موجود'
    });
  }

  license.active = Boolean(active);

  res.json({ ok: true, license });
});

// 6. إصدار رمز استعادة
app.post(['/admin/recovery/issue', '/api/admin/recovery/issue'], requireAdmin, (req, res) => {
  const { requestId } = req.body;

  const reqItem = db.recoveryRequests.find(
    r => r.requestId === requestId
  );

  if (!reqItem) {
    return res.status(404).json({
      ok: false,
      message: 'طلب الاستعادة غير موجود'
    });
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

// 7. تفعيل جهاز بكود
// يسمح بالتفعيل حتى لو انتهى الاشتراك؛ صلاحيات الإنشاء تُفحص في مساراتها الخاصة.
app.post(['/auth/activate', '/api/auth/activate'], (req, res) => {
  const { code, deviceId } = req.body;

  if (!code || !deviceId) {
    return res.status(400).json({
      ok: false,
      message: 'كود التحقق ومعرّف الجهاز مطلوبان'
    });
  }

  const license = db.licenses.find(
    l => l.code === String(code).trim()
  );

  if (!license || !license.active) {
    return res.status(403).json({
      ok: false,
      message: 'كود التحقق غير صحيح أو موقوف'
    });
  }

  const shop = db.shops.find(s => s.shopId === license.shopId);

  if (!shop || !shop.active) {
    return res.status(403).json({
      ok: false,
      message: 'حساب المحل غير نشط'
    });
  }

  if (license.deviceId && license.deviceId !== deviceId) {
    return res.status(403).json({
      ok: false,
      message: 'هذا الكود مرتبط بجهاز آخر ولا يمكن نقله'
    });
  }

  if (!license.deviceId) {
    license.deviceId = deviceId;
    license.activatedAt = new Date().toISOString();
  }

  const subscription = getSubscriptionStatus(shop);

  res.json({
    ok: true,
    activated: true,
    shopId: shop.shopId,
    shopName: shop.shopName,
    logoData: shop.logoData || null,
    planType: shop.planType,
    expiresAt: shop.expiresAt,
    subscription,
    settlementOnly: !subscription.active,
    role: license.role,
    deviceId: license.deviceId
  });
});

// 8. التحقق من الجهاز
// لا يمنع الدخول لمجرد انتهاء الاشتراك.
app.post(['/auth/verify-device', '/api/auth/verify-device'], (req, res) => {
  const { deviceId, shopId } = req.body;

  const license = db.licenses.find(
    l => l.deviceId === deviceId && (!shopId || l.shopId === shopId)
  );

  const shop = license
    ? db.shops.find(s => s.shopId === license.shopId)
    : null;

  if (!license || !license.active || !shop || !shop.active) {
    return res.status(403).json({
      ok: false,
      valid: false,
      message: 'الجهاز غير مفعّل أو تم إيقاف الترخيص'
    });
  }

  const subscription = getSubscriptionStatus(shop);

  res.json({
    ok: true,
    valid: true,
    shopId: shop.shopId,
    shopName: shop.shopName,
    logoData: shop.logoData || null,
    planType: shop.planType,
    expiresAt: shop.expiresAt,
    subscription,
    settlementOnly: !subscription.active,
    role: license.role
  });
});

// 9. طلب استعادة كلمة المرور
app.post(['/auth/forgot-password/request', '/api/auth/forgot-password/request'], (req, res) => {
  const { shopId, deviceId, role = 'manager' } = req.body;

  if (!deviceId) {
    return res.status(400).json({
      ok: false,
      message: 'معرّف الجهاز مطلوب'
    });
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

// 10. التحقق من رمز الاستعادة
app.post(['/auth/forgot-password/verify', '/api/auth/forgot-password/verify'], (req, res) => {
  const { requestId, recoveryCode, deviceId } = req.body;

  const reqItem = db.recoveryRequests.find(
    r => r.requestId === requestId
  );

  if (!reqItem || reqItem.status !== 'code_issued') {
    return res.status(400).json({
      ok: false,
      message: 'لم يتم إصدار رمز استعادة لهذا الطلب بعد'
    });
  }

  if (
    reqItem.deviceId !== deviceId ||
    reqItem.otpCode !== String(recoveryCode).trim()
  ) {
    return res.status(403).json({
      ok: false,
      message: 'رمز الاستعادة أو بيانات الجهاز غير صحيحة'
    });
  }

  reqItem.status = 'verified';
  reqItem.verifiedAt = new Date().toISOString();

  res.json({
    ok: true,
    verified: true,
    message: 'تم التحقق بنجاح، يمكنك الآن تعيين كلمة مرور/قفل جديد'
  });
});

// --- بيانات المحل: مخزون + إيجارات ---

function ensureShopData(shopId) {
  if (!db.shopData[shopId]) {
    db.shopData[shopId] = {
      branding: {},
      rules: {},
      inventory: [],
      rentals: []
    };
  }

  return db.shopData[shopId];
}

// التحقق من المحل والجهاز والترخيص.
// هذا الفحص لا يرفض الطلب بسبب انتهاء الاشتراك.
function shopBaseAuth(req, res, next) {
  const shopId = String(req.params.shopId || '').trim();
  const deviceId = String(req.headers['x-device-id'] || '').trim();

  if (!shopId) {
    return res.status(400).json({
      ok: false,
      message: 'معرف المحل مطلوب'
    });
  }

  if (!deviceId) {
    return res.status(401).json({
      ok: false,
      message: 'معرف الجهاز x-device-id مطلوب'
    });
  }

  const shop = db.shops.find(item => item.shopId === shopId);

  if (!shop || !shop.active) {
    return res.status(403).json({
      ok: false,
      message: 'المحل غير موجود أو موقوف'
    });
  }

  const subscription = getSubscriptionStatus(shop);

  const license = db.licenses.find(
    item =>
      item.shopId === shopId &&
      item.deviceId === deviceId &&
      item.active === true
  );

  if (!license) {
    return res.status(403).json({
      ok: false,
      message: 'هذا الجهاز غير مرتبط بترخيص مفعّل لهذا المحل'
    });
  }

  req.shop = shop;
  req.shopLicense = license;
  req.shopData = ensureShopData(shopId);
  req.subscriptionStatus = subscription;
  req.settlementOnly = !subscription.active;

  next();
}

// يستخدم فقط للعمليات التي يجب منعها عند انتهاء الاشتراك.
function shopSubscriptionOrReject(req, res, next) {
  shopBaseAuth(req, res, () => {
    if (req.settlementOnly) {
      return res.status(403).json({
        ok: false,
        message: req.subscriptionStatus.expired
          ? 'انتهت مدة اشتراك المحل - يمكنك فقط تسوية الحسابات القديمة'
          : 'اشتراك المحل غير نشط - يمكنك فقط تسوية الحسابات القديمة',
        subscription: req.subscriptionStatus,
        settlementOnly: true
      });
    }

    next();
  });
}

// يستخدم للقراءة والتسوية وإغلاق الإيجارات القديمة.
function shopSettlementOrReject(req, res, next) {
  shopBaseAuth(req, res, () => next());
}

function normalizeInventoryItem(item, index) {
  const source = item && typeof item === 'object' ? item : {};

  const quantity = Math.max(
    0,
    Number(source.quantity ?? source.qty ?? source.total ?? 0) || 0
  );

  const available = Math.max(
    0,
    Math.min(quantity, Number(source.available ?? quantity) || 0)
  );

  return {
    ...source,
    id: String(source.id || source.itemId || ('item_' + (index + 1))),
    name: String(source.name || source.itemName || '').trim(),
    quantity,
    qty: quantity,
    total: quantity,
    available,
    price: Math.max(
      0,
      Number(source.price ?? source.dailyPrice ?? 0) || 0
    )
  };
}

function normalizeRental(rental) {
  const source = rental && typeof rental === 'object' ? rental : {};

  const id = String(source.id || source.rentalId || generateId('rental'));
  const customer = String(
    source.customer ?? source.clientName ?? source.customerName ?? ''
  );

  const amount = Math.max(
    0,
    Number(source.amount ?? source.advanceAmount ?? source.grossTotal ?? 0) || 0
  );

  const itemName = String(
    source.itemName ?? source.equipmentName ?? ''
  );

  return {
    ...source,
    id,
    rentalId: String(source.rentalId || id),
    itemId: String(source.itemId || ''),
    quantity: Math.max(1, Number(source.quantity) || 1),
    customer,
    clientName: customer,
    customerName: customer,
    amount,
    advanceAmount: amount,
    grossTotal: amount,
    itemName,
    equipmentName: itemName,
    status: String(source.status || 'active')
  };
}

// تحميل بيانات المحل.
// مسموح حتى لو انتهى الاشتراك.
app.get('/api/shop/:shopId/bootstrap', shopSettlementOrReject, (req, res) => {
  const data = req.shopData;

  const branding = {
    shopName: req.shop.shopName,
    logoBase64: req.shop.logoData || null,
    ...(data.branding || {})
  };

  res.json({
    ok: true,
    shopId: req.shop.shopId,
    subscription: {
      ...req.subscriptionStatus,
      settlementOnly: req.settlementOnly,
      planType: req.shop.planType,
      expiresAt: req.shop.expiresAt || null
    },
    branding,
    rules: data.rules,
    inventory: data.inventory,
    rentals: data.rentals
  });
});

// سجل الإيجارات والشهور السابقة والبحث باسم الزبون.
// مسموح حتى لو انتهى الاشتراك.
app.get('/api/shop/:shopId/rentals', shopSettlementOrReject, (req, res) => {
  const month = String(req.query.month || '').trim();
  const customerQ = String(req.query.customer || '').trim().toLocaleLowerCase();
  const statusQ = String(req.query.status || '').trim();

  let rentals = [...req.shopData.rentals];

  if (month) {
    rentals = rentals.filter(
      r => String(r.createdAt || '').slice(0, 7) === month
    );
  }

  if (customerQ) {
    rentals = rentals.filter(r =>
      String(r.customer || r.customerName || '')
        .toLocaleLowerCase()
        .includes(customerQ)
    );
  }

  if (statusQ) {
    rentals = rentals.filter(
      r => String(r.status) === statusQ
    );
  }

  res.json({
    ok: true,
    shopId: req.shop.shopId,
    subscription: {
      ...req.subscriptionStatus,
      settlementOnly: req.settlementOnly
    },
    rentals
  });
});

// المخزون.
// إضافة معدات أو تعديل المخزون عبر هذا المسار يتطلب اشتراكاً سارياً.
app.put('/api/shop/:shopId/inventory', shopSubscriptionOrReject, (req, res) => {
  const items = Array.isArray(req.body.items)
    ? req.body.items
    : null;

  if (!items) {
    return res.status(400).json({
      ok: false,
      message: 'قائمة items مطلوبة'
    });
  }

  req.shopData.inventory = items.map(normalizeInventoryItem);

  res.json({
    ok: true,
    items: req.shopData.inventory,
    inventory: req.shopData.inventory
  });
});

// الإيجارات:
// - إنشاء إيجار جديد يتطلب اشتراكاً سارياً.
// - إغلاق إيجار قديم مسموح حتى بعد انتهاء الاشتراك.
// - إعادة المعدة للمخزون تتم مرة واحدة فقط عند الإغلاق.
app.post('/api/shop/:shopId/rentals', shopSettlementOrReject, (req, res) => {
  const payload = req.body && req.body.rental
    ? req.body.rental
    : req.body;

  const action = String(
    payload.action || req.body.action || 'create'
  ).toLowerCase();

  const rentalId = String(
    payload.rentalId || payload.id || ''
  ).trim();

  // السماح بالإغلاق فقط في وضع التسوية.
  if (req.settlementOnly && action !== 'close') {
    return res.status(403).json({
      ok: false,
      message: 'انتهت مدة اشتراك المحل - يمكنك فقط إغلاق حسابات الزبائن القديمة، ولا يمكنك فتح إيجار جديد',
      subscription: req.subscriptionStatus,
      settlementOnly: true
    });
  }

  // لا نقبل أي عملية غير الإنشاء أو الإغلاق.
  if (action !== 'create' && action !== 'close') {
    return res.status(400).json({
      ok: false,
      message: 'نوع العملية غير صحيح'
    });
  }

  // إغلاق إيجار قديم.
  if (action === 'close') {
    if (!rentalId) {
      return res.status(400).json({
        ok: false,
        message: 'معرف الإيجار مطلوب للإغلاق'
      });
    }

    const rental = req.shopData.rentals.find(
      item => item.id === rentalId || item.rentalId === rentalId
    );

    if (!rental) {
      return res.status(404).json({
        ok: false,
        message: 'الإيجار غير موجود'
      });
    }

    // منع إعادة إضافة الكمية للمخزون أكثر من مرة.
    if (rental.status !== 'closed') {
      const inventoryItem = req.shopData.inventory.find(
        item => item.id === rental.itemId
      );

      if (inventoryItem) {
        inventoryItem.available = Math.min(
          inventoryItem.quantity,
          inventoryItem.available + rental.quantity
        );
      }

      rental.status = 'closed';
      rental.closedAt = new Date().toISOString();
    }

    return res.json({
      ok: true,
      rental,
      inventory: req.shopData.inventory
    });
  }

  // إنشاء إيجار جديد.
  // في حالة انتهاء الاشتراك تم رفض الطلب قبل الوصول إلى هذا الجزء.
  const rental = normalizeRental(payload);

  if (!rental.itemId) {
    return res.status(400).json({
      ok: false,
      message: 'معرف المعدة itemId مطلوب'
    });
  }

  const existing = req.shopData.rentals.find(
    item =>
      item.id === rental.id ||
      (rental.rentalId && item.rentalId === rental.rentalId)
  );

  if (existing) {
    return res.json({
      ok: true,
      rental: existing,
      inventory: req.shopData.inventory,
      duplicate: true
    });
  }

  const inventoryItem = req.shopData.inventory.find(
    item => item.id === rental.itemId
  );

  if (!inventoryItem) {
    return res.status(404).json({
      ok: false,
      message: 'المعدة غير موجودة في المخزون'
    });
  }

  if (inventoryItem.available < rental.quantity) {
    return res.status(400).json({
      ok: false,
      message: 'الكمية المتاحة غير كافية'
    });
  }

  inventoryItem.available -= rental.quantity;

  rental.status = 'active';
  rental.createdAt = rental.createdAt || new Date().toISOString();

  req.shopData.rentals.push(rental);

  res.status(201).json({
    ok: true,
    rental,
    inventory: req.shopData.inventory
  });
});

// عرض إعدادات المحل.
// مسموح حتى لو انتهى الاشتراك.
app.get('/api/shop/:shopId/settings', shopSettlementOrReject, (req, res) => {
  res.json({
    ok: true,
    branding: {
      shopName: req.shop.shopName,
      logoBase64: req.shop.logoData || null,
      ...req.shopData.branding
    },
    rules: req.shopData.rules
  });
});

// تحديث إعدادات المحل.
// لا نمنع تعديل الإعدادات لمجرد انتهاء الاشتراك.
app.put('/api/shop/:shopId/settings', shopSettlementOrReject, (req, res) => {
  const body = req.body || {};

  if (body.branding && typeof body.branding === 'object') {
    req.shopData.branding = {
      ...req.shopData.branding,
      ...body.branding
    };
  }

  if (body.rules && typeof body.rules === 'object') {
    req.shopData.rules = {
      ...req.shopData.rules,
      ...body.rules
    };
  }

  res.json({
    ok: true,
    branding: {
      shopName: req.shop.shopName,
      logoBase64: req.shop.logoData || null,
      ...req.shopData.branding
    },
    rules: req.shopData.rules
  });
});

// صفحات الويب
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'www', 'admin.html'));
});

app.get('/worker', (req, res) => {
  res.sendFile(path.join(__dirname, 'www', 'index.html'));
});

app.get('/manager', (req, res) => {
  res.sendFile(path.join(__dirname, 'www', 'manager.html'));
});

app.use(express.static(path.join(__dirname, 'www')));

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
