const STORAGE_KEYS = {
  DEVICE_ID: 'eq_rental_device_id_v1',
  LICENSE: 'eq_rental_license_v1',
  LOCK: 'eq_rental_lock_v1',
  SERVER_URL: 'eq_rental_server_url_v1',
  RECOVERY_REQ: 'eq_rental_recovery_req_v1',
  INVENTORY: 'eq_rental_inventory_v1'
};

function getOrCreateDeviceId() {
  let id = localStorage.getItem(STORAGE_KEYS.DEVICE_ID);
  if (!id) {
    const rand = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    id = 'dev_' + rand;
    localStorage.setItem(STORAGE_KEYS.DEVICE_ID, id);
  }
  return id;
}

function getServerUrl() {
  return localStorage.getItem(STORAGE_KEYS.SERVER_URL) || 'http://localhost:3000';
}

function setServerUrl(url) {
  localStorage.setItem(STORAGE_KEYS.SERVER_URL, url.trim().replace(/\/+$/, ''));
}

function getLicense() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.LICENSE) || 'null');
  } catch {
    return null;
  }
}

function saveLicense(data) {
  localStorage.setItem(STORAGE_KEYS.LICENSE, JSON.stringify(data));
}

function getLockConfig() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCK) || 'null') || {
      enabled: false,
      method: 'none', // none | pin | password | pattern | biometric
      secretHash: null
    };
  } catch {
    return { enabled: false, method: 'none', secretHash: null };
  }
}

function saveLockConfig(cfg) {
  localStorage.setItem(STORAGE_KEYS.LOCK, JSON.stringify(cfg));
}

function getInventoryItems() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEYS.INVENTORY) || '[]');
    return Array.isArray(raw)
      ? raw.map(item => ({
          id: item.id || ('item_' + Math.random().toString(36).slice(2, 8)),
          name: item.name || '',
          qty: Number(item.qty) || 1,
          pricePerDay: Number(item.pricePerDay) || 0,
          notes: item.notes || '',
          createdAt: item.createdAt || new Date().toISOString(),
          updatedAt: item.updatedAt || null
        }))
      : [];
  } catch {
    return [];
  }
}

function saveInventoryItems(items) {
  localStorage.setItem(STORAGE_KEYS.INVENTORY, JSON.stringify(items));
}

async function hashSecret(plain) {
  const clean = String(plain).trim();
  if (window.crypto && window.crypto.subtle) {
    const enc = new TextEncoder().encode(clean);
    const buf = await window.crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  return btoa(unescape(encodeURIComponent(clean)));
}

const deviceId = getOrCreateDeviceId();
let isSessionUnlocked = false;
let selectedPattern = [];
let statusMessage = null;

function setStatus(text, isOk = true) {
  statusMessage = { text, isOk };
  render();
}

function clearStatus() {
  statusMessage = null;
}

async function activateWithServer(code, serverUrl) {
  setServerUrl(serverUrl);
  const res = await fetch(`${getServerUrl()}/auth/activate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: String(code).trim(), deviceId })
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'فشل التحقق من كود التفعيل');
  }
  saveLicense({
    activated: true,
    shopId: data.shopId,
    shopName: data.shopName,
    logoData: data.logoData || null,
    planType: data.planType || null,
    expiresAt: data.expiresAt || null,
    role: data.role,
    deviceId: data.deviceId,
    activatedAt: new Date().toISOString()
  });
  isSessionUnlocked = true;
}

async function sendForgotPasswordRequest() {
  const lic = getLicense();
  const res = await fetch(`${getServerUrl()}/auth/forgot-password/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      shopId: lic ? lic.shopId : null,
      deviceId,
      role: lic ? lic.role : 'manager'
    })
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'تعذر إرسال طلب الاستعادة');
  }
  localStorage.setItem(STORAGE_KEYS.RECOVERY_REQ, data.requestId);
  return data;
}

async function verifyRecoveryCode(requestId, recoveryCode) {
  const res = await fetch(`${getServerUrl()}/auth/forgot-password/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requestId: String(requestId).trim(),
      recoveryCode: String(recoveryCode).trim(),
      deviceId
    })
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'رمز الاستعادة غير صحيح');
  }
  saveLockConfig({ enabled: false, method: 'none', secretHash: null });
  isSessionUnlocked = true;
}

function renderStatusBox() {
  if (!statusMessage) return '';
  const cls = statusMessage.isOk ? 'msg msg-ok' : 'msg msg-err';
  return `<div class="${cls}">${statusMessage.text}</div>`;
}

function renderEmptyOrListInventory() {
  const items = getInventoryItems();

  const listHtml = items.length === 0
    ? `<p style="color:#94a3b8;font-size:0.88rem;padding:10px 0;">المخزن فارغ حالياً. أضف أول معدة أو غرض من النموذج بالأعلى.</p>`
    : items.map((item, idx) => `
        <div style="background:#0f172a;border:1px solid #334155;border-radius:10px;padding:12px;margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div>
              <strong>${item.name}</strong>
              <div style="color:#94a3b8;font-size:0.85rem;margin-top:2px;">
                الكمية: <span class="num-en">${item.qty}</span>
                | سعر الفترة/اليوم: <span class="num-en">${item.pricePerDay}</span>
                ${item.notes ? ` — ${item.notes}` : ''}
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-secondary" style="width:auto;padding:6px 10px;margin-top:0;" data-price-idx="${idx}">تعديل السعر</button>
              <button type="button" class="btn btn-danger" style="width:auto;padding:6px 10px;margin-top:0;" data-del-idx="${idx}">حذف</button>
            </div>
          </div>
        </div>
      `).join('');

  return `
    <div class="card">
      <h2>إضافة معدة للمخزن وتسعيرها</h2>
      <div class="field">
        <label>اسم المعدة / الغرض</label>
        <input id="invNameInput" type="text" placeholder="مثال: دريل كهربائي أو ماطور" />
      </div>
      <div class="field">
        <label>الكمية</label>
        <input id="invQtyInput" type="number" class="num-en" min="1" value="1" />
      </div>
      <div class="field">
        <label>سعر الإيجار (لليوم / للفترة)</label>
        <input id="invPriceInput" type="number" class="num-en" min="0" step="any" value="0" placeholder="مثال: 2000" />
      </div>
      <div class="field">
        <label>ملاحظة (اختياري)</label>
        <input id="invNotesInput" type="text" placeholder="مثال: مقاس كبير أو حالة ممتازة" />
      </div>
      <button id="addInvItemBtn" type="button" class="btn btn-primary">حفظ في المخزن</button>
      <div id="invStatusBox"></div>
    </div>

    <div class="card">
      <h2>المخزن والأسعار (<span class="num-en">${items.length}</span>)</h2>
      <div id="invItemsList">${listHtml}</div>
    </div>
  `;
}

function bindInventoryEvents(onAfterChange) {
  const addBtn = document.getElementById('addInvItemBtn');
  const statusEl = document.getElementById('invStatusBox');

  function showInvMsg(msg, ok = true) {
    if (!statusEl) return;
    statusEl.innerHTML = `<div class="msg ${ok ? 'msg-ok' : 'msg-err'}">${msg}</div>`;
  }

  if (addBtn) {
    addBtn.addEventListener('click', () => {
      const name = (document.getElementById('invNameInput')?.value || '').trim();
      const qty = Number(document.getElementById('invQtyInput')?.value || 0);
      const pricePerDay = Number(document.getElementById('invPriceInput')?.value || 0);
      const notes = (document.getElementById('invNotesInput')?.value || '').trim();

      if (!name) {
        return showInvMsg('اكتب اسم المعدة أولاً.', false);
      }
      if (!Number.isFinite(qty) || qty < 1) {
        return showInvMsg('أدخل كمية صحيحة (1 فأكثر).', false);
      }
      if (!Number.isFinite(pricePerDay) || pricePerDay < 0) {
        return showInvMsg('أدخل سعراً صحيحاً (0 فأكثر).', false);
      }

      const current = getInventoryItems();
      current.push({
        id: 'item_' + Date.now().toString(36),
        name,
        qty: Math.floor(qty),
        pricePerDay,
        notes,
        createdAt: new Date().toISOString(),
        updatedAt: null
      });
      saveInventoryItems(current);
      if (typeof onAfterChange === 'function') onAfterChange();
    });
  }

  document.querySelectorAll('[data-price-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.priceIdx);
      const current = getInventoryItems();
      if (idx < 0 || idx >= current.length) return;

      const target = current[idx];
      const nextVal = prompt(`أدخل السعر الجديد للمعدة (${target.name}):`, String(target.pricePerDay ?? 0));
      if (nextVal === null) return;

      const parsedPrice = Number(nextVal);
      if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
        return showInvMsg('السعر المدخل غير صحيح.', false);
      }

      current[idx].pricePerDay = parsedPrice;
      current[idx].updatedAt = new Date().toISOString();
      saveInventoryItems(current);
      if (typeof onAfterChange === 'function') onAfterChange();
    });
  });

  document.querySelectorAll('[data-del-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.delIdx);
      const current = getInventoryItems();
      if (idx >= 0 && idx < current.length) {
        current.splice(idx, 1);
        saveInventoryItems(current);
        if (typeof onAfterChange === 'function') onAfterChange();
      }
    });
  });
}

function renderActivationScreen() {
  const savedReqId = localStorage.getItem(STORAGE_KEYS.RECOVERY_REQ) || '';
  return `
    <div class="card">
      <h2>تفعيل التطبيق وربط الجهاز</h2>
      <p style="font-size:0.88rem;color:#cbd5e1;margin-bottom:12px;">
        التطبيق يعمل يومياً بدون إنترنت بعد التفعيل، ويتطلب اتصالاً أولياً لتأكيد كود التحقق وربط الجهاز.
      </p>
      <div class="meta-row">
        <span>معرّف الجهاز</span>
        <span class="num-en">${deviceId}</span>
      </div>

      <div class="field" style="margin-top:12px;">
        <label>رابط السيرفر</label>
        <input id="serverUrlInput" type="text" class="num-en" value="${getServerUrl()}" />
      </div>

      <div class="field">
        <label>كود التحقق (6 أرقام)</label>
        <input id="activationCodeInput" type="text" class="num-en" placeholder="123456" maxlength="12" />
      </div>

      <button id="activateBtn" class="btn btn-primary">تأكيد وتفعيل الجهاز</button>
      ${renderStatusBox()}
    </div>

    <div class="card">
      <h2>نسيت كلمة المرور / استعادة الضبط</h2>
      <p style="font-size:0.85rem;color:#94a3b8;margin-bottom:10px;">
        أرسل طلب الاستعادة للإدارة الرسمية للحصول على رمز جديد ثم أدخله لتأكيد الاستعادة.
      </p>
      <button id="forgotReqBtn" class="btn btn-secondary">طلب رمز استعادة من الإدارة</button>

      <div class="field" style="margin-top:12px;">
        <label>رقم الطلب</label>
        <input id="recReqIdInput" type="text" class="num-en" value="${savedReqId}" placeholder="rec_..." />
      </div>
      <div class="field">
        <label>رمز الاستعادة الجديد</label>
        <input id="recCodeInput" type="text" class="num-en" placeholder="أدخل الرمز الصادر من الإدارة" />
      </div>
      <button id="recVerifyBtn" class="btn btn-secondary">تأكيد رمز الاستعادة وإعادة الضبط</button>
    </div>
  `;
}

function renderLockScreen(lockCfg) {
  const isPattern = lockCfg.method === 'pattern';
  return `
    <div class="card">
      <h2>قفل الحماية</h2>
      <p style="font-size:0.88rem;color:#cbd5e1;margin-bottom:10px;">
        طريقة القفل المفعّلة: <strong>${lockCfg.method}</strong> (يعمل محلياً بدون إنترنت)
      </p>

      ${isPattern ? `
        <div class="pattern-grid" id="unlockPatternGrid">
          ${[1,2,3,4,5,6,7,8,9].map(n => `
            <button type="button" class="pattern-dot num-en ${selectedPattern.includes(n) ? 'selected' : ''}" data-dot="${n}">${n}</button>
          `).join('')}
        </div>
        <button id="clearPatternUnlockBtn" class="btn btn-secondary">مسح النمط</button>
      ` : `
        <div class="field">
          <label>أدخل الرمز أو كلمة السر</label>
          <input id="unlockSecretInput" type="${lockCfg.method === 'pin' ? 'number' : 'password'}" class="num-en" placeholder="أدخل الرمز هنا" />
        </div>
      `}

      <button id="unlockBtn" class="btn btn-primary">فتح القفل</button>
      ${lockCfg.method === 'biometric' ? `
        <button id="biometricBtn" class="btn btn-secondary">محاولة فتح بالبصمة</button>
      ` : ''}
      <button id="openRecoveryFromLockBtn" class="btn btn-secondary">نسيت كلمة المرور؟</button>
      ${renderStatusBox()}
    </div>
  `;
}

function renderMainApp(lic, lockCfg) {
  const selectedMethod = document.getElementById('lockMethodSelect')?.value || lockCfg.method;
  const isPat = selectedMethod === 'pattern';

  return `
    <div class="card">
      <h2>معلومات المحل والترخيص</h2>
      <div class="meta-row"><span>اسم المحل</span><span>${lic.shopName}</span></div>
      <div class="meta-row"><span>الدور</span><span>${lic.role === 'manager' ? 'مدير المحل' : 'المحل / العامل'}</span></div>
      <div class="meta-row"><span>وضع التشغيل</span><span>جاهز للعمل بدون إنترنت</span></div>
      <div class="meta-row"><span>معرّف الجهاز</span><span class="num-en">${lic.deviceId}</span></div>
    </div>

    ${renderEmptyOrListInventory()}

    <div class="card">
      <h2>قفل الحماية الاختياري (مثل الجوال)</h2>
      <div class="field">
        <label>حالة القفل</label>
        <select id="lockEnabledSelect">
          <option value="false" ${!lockCfg.enabled ? 'selected' : ''}>معطّل (اختياري - يفتح مباشرة)</option>
          <option value="true" ${lockCfg.enabled ? 'selected' : ''}>مفعّل</option>
        </select>
      </div>

      <div class="field">
        <label>طريقة القفل</label>
        <select id="lockMethodSelect">
          <option value="pin" ${lockCfg.method === 'pin' ? 'selected' : ''}>رمز (PIN)</option>
          <option value="password" ${lockCfg.method === 'password' ? 'selected' : ''}>كلمة سر</option>
          <option value="pattern" ${lockCfg.method === 'pattern' ? 'selected' : ''}>نمط</option>
          <option value="biometric" ${lockCfg.method === 'biometric' ? 'selected' : ''}>بصمة</option>
        </select>
      </div>

      <div id="setPatternBox" class="field" style="display:${isPat ? 'block' : 'none'};">
        <label>ارسم النمط بالضغط على الأرقام بالترتيب</label>
        <div class="pattern-grid" id="setupPatternGrid">
          ${[1,2,3,4,5,6,7,8,9].map(n => `
            <button type="button" class="pattern-dot num-en ${selectedPattern.includes(n) ? 'selected' : ''}" data-dot="${n}">${n}</button>
          `).join('')}
        </div>
        <button id="clearSetupPatternBtn" class="btn btn-secondary">مسح النمط</button>
      </div>

      <div id="setSecretBox" class="field" style="display:${!isPat ? 'block' : 'none'};">
        <label>تعيين الرمز أو كلمة السر (يُحفظ مشفراً محلياً)</label>
        <input id="newSecretInput" type="password" class="num-en" placeholder="اتركه فارغاً إذا كنت تحدّث الحالة فقط" />
      </div>

      <button id="saveLockBtn" class="btn btn-primary">حفظ إعدادات القفل</button>
      ${renderStatusBox()}
    </div>
  `;
}

function bindEvents(lic, lockCfg, viewMode) {
  if (viewMode === 'main') {
    bindInventoryEvents(() => render());
  }

  const activateBtn = document.getElementById('activateBtn');
  if (activateBtn) {
    activateBtn.addEventListener('click', async () => {
      clearStatus();
      const code = document.getElementById('activationCodeInput').value;
      const srv = document.getElementById('serverUrlInput').value;
      try {
        await activateWithServer(code, srv);
        setStatus('تم تفعيل الجهاز وربطه بالمحل بنجاح.');
      } catch (err) {
        setStatus(err.message, false);
      }
    });
  }

  const forgotReqBtn = document.getElementById('forgotReqBtn');
  if (forgotReqBtn) {
    forgotReqBtn.addEventListener('click', async () => {
      clearStatus();
      try {
        const data = await sendForgotPasswordRequest();
        setStatus(`تم إرسال الطلب. رقم الطلب: ${data.requestId} — بانتظار الرمز من الإدارة الرسمية.`);
      } catch (err) {
        setStatus(err.message, false);
      }
    });
  }

  const recVerifyBtn = document.getElementById('recVerifyBtn');
  if (recVerifyBtn) {
    recVerifyBtn.addEventListener('click', async () => {
      clearStatus();
      const reqId = document.getElementById('recReqIdInput').value;
      const recCode = document.getElementById('recCodeInput').value;
      try {
        await verifyRecoveryCode(reqId, recCode);
        setStatus('تم تأكيد رمز الاستعادة وإعادة ضبط القفل بنجاح.');
      } catch (err) {
        setStatus(err.message, false);
      }
    });
  }

  const unlockBtn = document.getElementById('unlockBtn');
  if (unlockBtn) {
    unlockBtn.addEventListener('click', async () => {
      clearStatus();
      if (lockCfg.method === 'pattern') {
        const h = await hashSecret(selectedPattern.join('-'));
        if (h === lockCfg.secretHash) {
          selectedPattern = [];
          isSessionUnlocked = true;
          render();
        } else {
          setStatus('النمط غير صحيح', false);
        }
      } else {
        const val = document.getElementById('unlockSecretInput').value;
        const h = await hashSecret(val);
        if (h === lockCfg.secretHash) {
          isSessionUnlocked = true;
          render();
        } else {
          setStatus('الرمز أو كلمة السر غير صحيحة', false);
        }
      }
    });
  }

  document.querySelectorAll('.pattern-dot').forEach(btn => {
    btn.addEventListener('click', () => {
      const dot = Number(btn.dataset.dot);
      if (!selectedPattern.includes(dot)) {
        selectedPattern.push(dot);
      }
      render();
    });
  });

  const clearPatternUnlockBtn = document.getElementById('clearPatternUnlockBtn');
  if (clearPatternUnlockBtn) {
    clearPatternUnlockBtn.addEventListener('click', () => {
      selectedPattern = [];
      render();
    });
  }

  const clearSetupPatternBtn = document.getElementById('clearSetupPatternBtn');
  if (clearSetupPatternBtn) {
    clearSetupPatternBtn.addEventListener('click', () => {
      selectedPattern = [];
      render();
    });
  }

  const lockMethodSelect = document.getElementById('lockMethodSelect');
  if (lockMethodSelect) {
    lockMethodSelect.addEventListener('change', () => {
      selectedPattern = [];
      const isPat = lockMethodSelect.value === 'pattern';
      document.getElementById('setPatternBox').style.display = isPat ? 'block' : 'none';
      document.getElementById('setSecretBox').style.display = isPat ? 'none' : 'block';
    });
  }

  const saveLockBtn = document.getElementById('saveLockBtn');
  if (saveLockBtn) {
    saveLockBtn.addEventListener('click', async () => {
      clearStatus();
      const enabled = document.getElementById('lockEnabledSelect').value === 'true';
      const method = document.getElementById('lockMethodSelect').value;
      const newSecretVal = document.getElementById('newSecretInput')?.value || '';

      let secretHash = lockCfg.secretHash;
      if (enabled) {
        if (method === 'pattern') {
          if (selectedPattern.length >= 3) {
            secretHash = await hashSecret(selectedPattern.join('-'));
          } else if (!secretHash) {
            return setStatus('اختر 3 نقاط على الأقل لتعيين النمط', false);
          }
        } else if (method !== 'biometric') {
          if (newSecretVal.trim().length > 0) {
            secretHash = await hashSecret(newSecretVal.trim());
          } else if (!secretHash) {
            return setStatus('أدخل رمزاً أو كلمة سر لتفعيل هذا القفل', false);
          }
        }
      }

      saveLockConfig({ enabled, method, secretHash });
      selectedPattern = [];
      setStatus('تم حفظ إعدادات قفل الحماية بنجاح.');
    });
  }

  const openRecoveryFromLockBtn = document.getElementById('openRecoveryFromLockBtn');
  if (openRecoveryFromLockBtn) {
    openRecoveryFromLockBtn.addEventListener('click', () => {
      clearStatus();
      localStorage.removeItem(STORAGE_KEYS.LICENSE);
      isSessionUnlocked = false;
      render();
    });
  }

  const biometricBtn = document.getElementById('biometricBtn');
  if (biometricBtn) {
    biometricBtn.addEventListener('click', () => {
      setStatus('البصمة تُفعّل عبر إضافة أندرويد الحيوية عند بناء APK؛ يمكنك استخدام الرمز أو كلمة السر هنا.', false);
    });
  }
}

function render() {
  const appEl = document.getElementById('app');
  const headerEl = document.querySelector('.app-header');
  const lic = getLicense();
  const lockCfg = getLockConfig();

  const isActivated = Boolean(lic && lic.activated && lic.deviceId === deviceId);

  if (headerEl) {
    const titleText = isActivated ? (lic.shopName || 'تأجير المعدات') : 'تأجير المعدات';
    const logoHtml = (isActivated && lic.logoData)
      ? `<img src="${lic.logoData}" alt="${titleText}" class="shop-logo" />`
      : '';

    headerEl.innerHTML = `
      <div class="brand-wrap">
        ${logoHtml}
        <h1>${titleText}</h1>
      </div>
    `;
  }

  if (!isActivated) {
    appEl.innerHTML = renderActivationScreen();
    bindEvents(lic, lockCfg, 'activation');
    return;
  }

  if (lockCfg.enabled && !isSessionUnlocked && lockCfg.method !== 'none') {
    appEl.innerHTML = renderLockScreen(lockCfg);
    bindEvents(lic, lockCfg, 'lock');
    return;
  }

  isSessionUnlocked = true;
  appEl.innerHTML = renderMainApp(lic, lockCfg);
  bindEvents(lic, lockCfg, 'main');
}

render();
