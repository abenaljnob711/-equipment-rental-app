const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'CHANGE_THIS_ADMIN_SECRET';

app.use(cors());
app.use(express.json({ limit: '5mb' }));

// تخزين مبدئي في الذاكرة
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

function calculateSubscriptionExpiry({
  planType = 'months',
  months = 1,
  days = null
}) {
  if (planType === 'free') {
    return null;
  }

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

// مفتاح الإدارة الموحد مع admin.html
function requireAdmin(req, res, next) {
  const key = req.headers['x-admin-secret'];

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

// ==========================================
// مسارات الإدارة الرسمية
// نقبل العنوان القديم والجديد بنفس الدالة
// ==========================================

// 1. إنشاء محل جديد
app.post(
  ['/admin/shops', '/api/admin/shops'],
  requireAdmin,
  (req, res) => {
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
      return res.status(400).json({
        ok: false,
        message: 'اسم المحل مطلوب'
      });
    }

    const normalizedPlan = ['free', 'months', 'days'].includes(planType)
      ? planType
      : 'months';

    const expiresAt = calculateSubscriptionExpiry({
      planType: normalizedPlan,
      months,
      days
    });

    const nowIso = new Date().toISOString();

    const shop = {
      shopId: generateId('shop'),
      shopName: shopName.trim(),
      logoData:
        typeof logoData === 'string' && logoData.trim()
          ? logoData.trim()
          : null,
      maxDevices: Math.max(1, Number(maxDevices) || 2),
      planType: normalizedPlan,
      months:
        normalizedPlan === 'months'
          ? Math.max(1, Number(months) || 1)
          : null,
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
  }
);

// 2. إضافة جهاز / توليد كود تحقق جديد
app.post(
  ['/admin/licenses', '/api/admin/licenses'],
  requireAdmin,
  (req, res) => {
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
  }
);

// 3. تحديث اسم المحل والشعار
app.post(
  ['/admin/shops/branding', '/api/admin/shops/branding'],
  requireAdmin,
  (req, res) => {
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

    res.json({
      ok: true,
      shop
    });
  }
);

// 4. تحديد أو تجديد مدة الاشتراك
app.post(
  ['/admin/subscriptions/set', '/api/admin/subscriptions/set'],
  requireAdmin,
  (req, res) => {
    const {
      shopId,
      planType = 'months',
      months = 1,
      days = null,
      active = true
    } = req.body;

    const shop = db.shops.find(s => s.shopId === shopId);

    if (!shop) {
      return res.status(404).json({
        ok: false,
        message: 'المحل غير موجود'
      });
    }

    const normalizedPlan = ['free', 'months', 'days'].includes(planType)
      ? planType
      : 'months';

    shop.planType = normalizedPlan;

    shop.months =
      normalizedPlan === 'months'
        ? Math.max(1, Number(months) || 1)
        : null;

    shop.days = normalizedPlan === 'days' ? Number(days) : null;

    shop.expiresAt = calculateSubscriptionExpiry({
      planType: normalizedPlan,
      months,
      days
    });

    shop.active = Boolean(active);
    shop.updatedAt = new Date().toISOString();

    res.json({
      ok: true,
      shop
    });
  }
);

// 5. إيقاف أو تفعيل جهاز/كود
app.post(
  ['/admin/licenses/toggle', '/api/admin/licenses/toggle'],
  requireAdmin,
  (req, res) => {
    const { code, active } = req.body;

    const license = db.licenses.find(l => l.code === code);

    if (!license) {
      return res.status(404).json({
        ok: false,
        message: 'كود التحقق غير موجود'
      });
    }

    license.active = Boolean(active);

    res.json({
      ok: true,
      license
    });
  }
);

// 6. إصدار رمز استعادة كلمة المرور
app.post(
  ['/admin/recovery/issue', '/api/admin/recovery/issue'],
  requireAdmin,
  (req, res) => {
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
  }
);

// 7. عرض المحلات والأكواد وطلبات الاستعادة
app.get(
  ['/admin/overview', '/api/admin/overview'],
  requireAdmin,
  (req, res) => {
    const totalSoldShops = db.shops.length;

    const data = db.shops.map(shop => ({
      ...shop,
      expired: isSubscriptionExpired(shop),
      licenses: db.licenses.filter(
        l => l.shopId === shop.shopId
      )
    }));

    res.json({
      ok: true,
      totalSoldShops,
      shops: data,
      pendingRecoveryRequests: db.recoveryRequests.filter(
        r => r.status === 'pending_admin_code'
      )
    });
  }
);

// ==========================================
// مسارات التطبيقات
// ==========================================

// 1. تفعيل التطبيق وربطه بالجهاز
app.post('/auth/activate', (req, res) => {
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

  const shop = db.shops.find(
    s => s.shopId === license.shopId
  );

  if (!shop || !shop.active) {
    return res.status(403).json({
      ok: false,
      message: 'حساب المحل غير نشط'
    });
  }

  if (isSubscriptionExpired(shop)) {
    return res.status(403).json({
      ok: false,
      message: 'انتهت مدة اشتراك المحل، يرجى التواصل مع الإدارة الرسمية للتجديد'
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

// 2. التحقق من حالة الجهاز والاشتراك
app.post('/auth/verify-device', (req, res) => {
  const { deviceId, shopId } = req.body;

  const license = db.licenses.find(
    l => l.deviceId === deviceId &&
      (!shopId || l.shopId === shopId)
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

  if (isSubscriptionExpired(shop)) {
    return res.status(403).json({
      ok: false,
      valid: false,
      message: 'انتهت مدة اشتراك المحل'
    });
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

// 3. طلب استعادة كلمة المرور
app.post('/auth/forgot-password/request', (req, res) => {
  const {
    shopId,
    deviceId,
    role = 'manager'
  } = req.body;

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

// 4. تأكيد رمز الاستعادة
app.post('/auth/forgot-password/verify', (req, res) => {
  const {
    requestId,
    recoveryCode,
    deviceId
  } = req.body;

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

// ==========================================
// واجهة المحل: فحص الاشتراك والجهاز قبل كل طلب
// ==========================================

function ensureShopData(shopId) {
  if (!db.shopData[shopId]) {
    db.shopData[shopId] = {
      inventory: [],
      rentals: [],
      branding: {},
      rules: {
        requireClientName: true,
        allowPriceEdit: false,
        allowDiscount: false,
        allowCloseRental: true,
        maxDiscount: 0
      }
    };
  }

  return db.shopData[shopId];
}

// فحص المحل والاشتراك والجهاز والترخيص
function shopSubscriptionOrReject(req, res, next) {
  const shopId = String(req.params.shopId || '').trim();
  const deviceId = String(
    req.headers['x-device-id'] || ''
  ).trim();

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

  const shop = db.shops.find(
    item => item.shopId === shopId
  );

  if (!shop || !shop.active) {
    return res.status(403).json({
      ok: false,
      message: 'المحل غير موجود أو موقوف'
    });
  }

  const subscription = getSubscriptionStatus(shop);

  if (!subscription.active) {
    return res.status(403).json({
      ok: false,
      message: subscription.expired
        ? 'انتهت مدة اشتراك المحل'
        : 'اشتراك المحل غير نشط',
      subscription
    });
  }

  // يجب أن يكون الجهاز مرتبطاً بترخيص مفعّل لنفس المحل
  const license = db.licenses.find(item =>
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

  next();
}

// توحيد أسماء حقول المخزون القديمة والجديدة
function normalizeInventoryItem(item, index) {
  const source = item && typeof item === 'object'
    ? item
    : {};

  // نقبل quantity أو qty أو total
  const quantity = Math.max(
    0,
    Number(
      source.quantity ??
      source.qty ??
      source.total ??
      0
    ) || 0
  );

  const available = Math.max(
    0,
    Math.min(
      quantity,
      Number(source.available ?? quantity) || 0
    )
  );

  return {
    ...source,
    id: String(
      source.id ||
      source.itemId ||
      ('item_' + (index + 1))
    ),
    name: String(
      source.name || source.itemName || ''
    ).trim(),

    // الأسماء الثلاثة تحمل القيمة نفسها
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

// توحيد أسماء حقول الإيجار القديمة والجديدة
function normalizeRental(rental) {
  const source = rental && typeof rental === 'object'
    ? rental
    : {};

  const id = String(
    source.id ||
    source.rentalId ||
    generateId('rental')
  );

  // اسم العميل: نقبل جميع الأسماء القديمة والجديدة
  const customer = String(
    source.customer ??
    source.clientName ??
    source.customerName ??
    ''
  );

  // المبلغ: نقبل جميع الأسماء القديمة والجديدة
  const amount = Math.max(
    0,
    Number(
      source.amount ??
      source.advanceAmount ??
      source.grossTotal ??
      0
    ) || 0
  );

  // اسم المعدة: نقبل الاسمين
  const itemName = String(
    source.itemName ??
    source.equipmentName ??
    ''
  );

  return {
    ...source,
    id,
    rentalId: String(source.rentalId || id),
    itemId: String(source.itemId || ''),

    quantity: Math.max(1, Number(source.quantity) || 1),

    // الأسماء الثلاثة للعميل تحمل القيمة نفسها
    customer,
    clientName: customer,
    customerName: customer,

    // الأسماء الثلاثة للمبلغ تحمل القيمة نفسها
    amount,
    advanceAmount: amount,
    grossTotal: amount,

    // اسما المعدة يحملان القيمة نفسها
    itemName,
    equipmentName: itemName,

    status: String(source.status || 'active')
  };
}

// جلب بيانات البداية للمحل
app.get(
  '/api/shop/:shopId/bootstrap',
  shopSubscriptionOrReject,
  (req, res) => {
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
        planType: req.shop.planType,
        expiresAt: req.shop.expiresAt || null
      },
      branding,
      rules: data.rules,
      inventory: data.inventory,
      rentals: data.rentals
    });
  }
);

// حفظ المخزون
app.put(
  '/api/shop/:shopId/inventory',
  shopSubscriptionOrReject,
  (req, res) => {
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
  }
);

// إنشاء إيجار أو إغلاق إيجار قائم
app.post(
  '/api/shop/:shopId/rentals',
  shopSubscriptionOrReject,
  (req, res) => {
    const payload =
      req.body && req.body.rental
        ? req.body.rental
        : req.body;

    const action = String(
      payload.action || req.body.action || 'create'
    ).toLowerCase();

    const rentalId = String(
      payload.rentalId || payload.id || ''
    ).trim();

    if (action === 'close') {
      if (!rentalId) {
        return res.status(400).json({
          ok: false,
          message: 'معرف الإيجار مطلوب للإغلاق'
        });
      }

      const rental = req.shopData.rentals.find(
        item =>
          item.id === rentalId ||
          item.rentalId === rentalId
      );

      if (!rental) {
        return res.status(404).json({
          ok: false,
          message: 'الإيجار غير موجود'
        });
      }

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

    const rental = normalizeRental(payload);

    if (!rental.itemId) {
      return res.status(400).json({
        ok: false,
        message: 'معرف المعدة itemId مطلوب'
      });
    }

    // منع تكرار إنشاء الإيجار وخصم المخزون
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
    rental.createdAt =
      rental.createdAt || new Date().toISOString();

    req.shopData.rentals.push(rental);

    res.status(201).json({
      ok: true,
      rental,
      inventory: req.shopData.inventory
    });
  }
);

// قراءة إعدادات المحل
app.get(
  '/api/shop/:shopId/settings',
  shopSubscriptionOrReject,
  (req, res) => {
    res.json({
      ok: true,
      branding: {
        shopName: req.shop.shopName,
        logoBase64: req.shop.logoData || null,
        ...req.shopData.branding
      },
      rules: req.shopData.rules
    });
  }
);

// حفظ إعدادات المحل
app.put(
  '/api/shop/:shopId/settings',
  shopSubscriptionOrReject,
  (req, res) => {
    const body = req.body || {};

    if (
      body.branding &&
      typeof body.branding === 'object'
    ) {
      req.shopData.branding = {
        ...req.shopData.branding,
        ...body.branding
      };
    }

    if (
      body.rules &&
      typeof body.rules === 'object'
    ) {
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
  }
);

// عرض الصفحة الرئيسية وملفات www
app.get('/', (req, res) => {
  res.sendFile(
    path.join(__dirname, 'www', 'index.html')
  );
});

app.use(express.static(path.join(__dirname, 'www')));

// تشغيل السيرفر
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
