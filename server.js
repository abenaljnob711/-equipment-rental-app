<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><style>
@font-face {
  font-family: "Optimistic";
  font-style: normal;
  font-weight: 400 600;
  font-display: swap;
  src: url("/fonts/OptimisticAI_VF_Optimized.woff2") format("woff2");
}
@font-face {
  font-family: "Optimistic Mono";
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url("/fonts/OptimisticMono_W_TextRegular.woff2") format("woff2");
}
:where(html) {
  font-family: "Optimistic", system-ui, sans-serif;
}
:where(code, pre, kbd, samp) {
  font-family: "Optimistic Mono", ui-monospace, monospace;
}
</style>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>إدارة المحلات - نظام تأجير المعدات</title>
  <style>
    :root { --bg:#0f1117; --card:#181b24; --card-2:#202430; --border:#2c3142; --text:#f3f4f6; --muted:#9ca3af; --accent:#3b82f6; --accent-hover:#2563eb; --success:#10b981; --danger:#ef4444; --warning:#f59e0b; }
    * { box-sizing:border-box; margin:0; padding:0; font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif; }
    body { background:var(--bg); color:var(--text); padding:16px; line-height:1.5; }
    .container { max-width:1120px; margin:0 auto; display:grid; gap:16px; }
    .header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:10px; background:var(--card); border:1px solid var(--border); padding:16px; border-radius:12px; }
    .header h1 { font-size:1.2rem; font-weight:700; }
    .status-badge { font-size:.85rem; padding:6px 12px; border-radius:999px; background:var(--card-2); border:1px solid var(--border); color:var(--muted); font-variant-numeric:tabular-nums; }
    .status-badge.ok { color:#6ee7b7; border-color:rgba(16,185,129,.4); background:rgba(16,185,129,.12); }
    .status-badge.err { color:#fca5a5; border-color:rgba(239,68,68,.4); background:rgba(239,68,68,.12); }
    .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; }
    .card-title { font-size:1rem; font-weight:700; margin-bottom:12px; }
    .grid-2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:12px; }
    .grid-3 { display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr)); gap:12px; }
    .field { display:flex; flex-direction:column; gap:6px; }
    label { font-size:.85rem; color:var(--muted); }
    input, select { background:var(--card-2); color:var(--text); border:1px solid var(--border); border-radius:8px; padding:10px 12px; font-size:.95rem; outline:none; width:100%; }
    input:focus, select:focus { border-color:var(--accent); }
    .ltr-input { direction:ltr; text-align:left; font-variant-numeric:tabular-nums; }
    .actions { display:flex; flex-wrap:wrap; gap:10px; margin-top:12px; }
    button { border:none; border-radius:8px; padding:9px 14px; font-size:.88rem; font-weight:600; cursor:pointer; transition:.15s ease; color:#fff; }
    button:disabled { opacity:.5; cursor:not-allowed; }
    .btn-primary { background:var(--accent); } .btn-primary:hover:not(:disabled) { background:var(--accent-hover); }
    .btn-success { background:var(--success); color:#06281e; } .btn-warning { background:var(--warning); color:#271802; } .btn-danger { background:var(--danger); } .btn-ghost { background:var(--card-2); border:1px solid var(--border); color:var(--text); }
    .table-wrap { width:100%; overflow-x:auto; border-radius:10px; border:1px solid var(--border); }
    table { width:100%; border-collapse:collapse; min-width:760px; font-variant-numeric:tabular-nums; }
    th, td { padding:11px 12px; text-align:right; border-bottom:1px solid var(--border); font-size:.9rem; }
    th { background:var(--card-2); color:var(--muted); font-weight:600; } tr:last-child td { border-bottom:none; }
    .pill { display:inline-block; padding:3px 9px; border-radius:999px; font-size:.78rem; font-weight:700; } .pill-active { background:rgba(16,185,129,.15); color:#6ee7b7; } .pill-inactive { background:rgba(239,68,68,.15); color:#fca5a5; }
    .row-actions { display:flex; flex-wrap:wrap; gap:6px; }
    .toast { position:fixed; bottom:18px; left:18px; right:18px; max-width:540px; margin:0 auto; padding:12px 16px; border-radius:10px; background:var(--card-2); border:1px solid var(--border); color:var(--text); font-size:.9rem; z-index:999; display:none; box-shadow:0 10px 25px rgba(0,0,0,.45); } .toast.show { display:block; }
    .hint { font-size:.8rem; color:var(--muted); }
  </style>
</head>
<body>
  <div class="container">
    <div class="header"><h1>لوحة الإدارة - المحلات والأجهزة</h1><div id="connectionStatus" class="status-badge">غير متصل</div></div>
    <div class="card">
      <div class="card-title">إعدادات السيرفر والمصادقة</div>
      <div class="grid-2">
        <div class="field"><label for="apiUrlInput">رابط السيرفر (API_URL)</label><input type="url" id="apiUrlInput" class="ltr-input" placeholder="https://equipment-rental-app-4zpm.onrender.com" /></div>
        <div class="field"><label for="adminSecretInput">مفتاح الإدارة (ADMIN_SECRET)</label><input type="password" id="adminSecretInput" class="ltr-input" placeholder="أدخل ADMIN_SECRET" /></div>
      </div>
      <div class="actions"><button id="saveAndLoadBtn" class="btn-primary" type="button">حفظ وجلب المحلات</button><button id="toggleSecretBtn" class="btn-ghost" type="button">إظهار / إخفاء المفتاح</button></div>
    </div>
    <div class="card">
      <div class="card-title">إضافة محل جديد</div>
      <form id="addShopForm">
        <div class="grid-3">
          <div class="field"><label for="shopNameInput">اسم المحل (shopName)</label><input type="text" id="shopNameInput" placeholder="مثال: حماس لتأجير المعدات" required /></div>
          <div class="field"><label for="planTypeInput">نوع الاشتراك (planType)</label><select id="planTypeInput"><option value="free" selected>مجاني - للانطلاقة</option><option value="months">بفلوس - شهور</option><option value="days">بفلوس - أيام</option></select><span class="hint" id="planHint">مجاني: بدون مدة، لا ينتهي</span></div>
          <div class="field" id="monthsField" style="display:none"><label for="monthsInput">مدة الاشتراك بالشهور (months)</label><input type="number" id="monthsInput" class="ltr-input" min="1" step="1" value="1" /></div>
          <div class="field" id="daysField" style="display:none"><label for="daysInput">مدة الاشتراك بالأيام (days)</label><input type="number" id="daysInput" class="ltr-input" min="1" step="1" value="30" /></div>
          <div class="field"><label for="deviceIdInput">معرف الجهاز (deviceId - اختياري)</label><input type="text" id="deviceIdInput" class="ltr-input" placeholder="اتركه فارغاً إذا لم يرتبط بجهاز" /></div>
        </div>
        <div class="actions"><button type="submit" id="addShopBtn" class="btn-success">إضافة المحل</button></div>
      </form>
    </div>
    <div class="card">
      <div class="card-title">قائمة المحلات</div>
      <div class="table-wrap"><table><thead><tr><th>#</th><th>اسم المحل</th><th>معرف المحل (shopId)</th><th>الشهور / الانتهاء</th><th>الجهاز (deviceId)</th><th>الحالة</th><th>التحكم</th></tr></thead><tbody id="shopsTableBody"><tr><td colspan="7" style="text-align:center;color:var(--muted)">أدخل رابط السيرفر ومفتاح الإدارة ثم اضغط "حفظ وجلب المحلات".</td></tr></tbody></table></div>
    </div>
  </div>
  <div id="toast" class="toast"></div>
  <script>
    const DEFAULT_API_URL = "https://equipment-rental-app-4zpm.onrender.com";
    const STORAGE_KEYS = { apiUrl: "mustajer_admin_api_url", secret: "mustajer_admin_secret" };
    const apiUrlInput = document.getElementById("apiUrlInput");
    const adminSecretInput = document.getElementById("adminSecretInput");
    const saveAndLoadBtn = document.getElementById("saveAndLoadBtn");
    const toggleSecretBtn = document.getElementById("toggleSecretBtn");
    const addShopForm = document.getElementById("addShopForm");
    const addShopBtn = document.getElementById("addShopBtn");
    const shopsTableBody = document.getElementById("shopsTableBody");
    const connectionStatus = document.getElementById("connectionStatus");
    const toastEl = document.getElementById("toast");
    const planTypeInput = document.getElementById("planTypeInput");
    const monthsField = document.getElementById("monthsField");
    const daysField = document.getElementById("daysField");
    const planHint = document.getElementById("planHint");
    let toastTimer = null;
    function showToast(message, isError=false){ toastEl.textContent=message; toastEl.style.borderColor=isError?"rgba(239,68,68,.6)":"rgba(16,185,129,.6)"; toastEl.classList.add("show"); clearTimeout(toastTimer); toastTimer=setTimeout(()=>toastEl.classList.remove("show"),3800); }
    function setStatus(text,type="neutral"){ connectionStatus.textContent=text; connectionStatus.className="status-badge"; if(type==="ok")connectionStatus.classList.add("ok"); if(type==="err")connectionStatus.classList.add("err"); }
    function getCleanApiUrl(){ const raw=(apiUrlInput.value||"").trim().replace(/\/+$/,""); if(!raw) throw new Error("يرجى إدخال رابط السيرفر (API_URL)."); return raw; }
    function getAdminSecret(){ const secret=(adminSecretInput.value||"").trim(); if(!secret) throw new Error("يرجى إدخال مفتاح الإدارة (ADMIN_SECRET)."); return secret; }
    function saveConfig(){ const apiUrl=getCleanApiUrl(); const secret=getAdminSecret(); localStorage.setItem(STORAGE_KEYS.apiUrl,apiUrl); localStorage.setItem(STORAGE_KEYS.secret,secret); return {apiUrl,secret}; }
    function updatePlanFields(){
      const v = planTypeInput.value;
      monthsField.style.display = v==="months" ? "flex" : "none";
      daysField.style.display = v==="days" ? "flex" : "none";
      if(v==="free") planHint.textContent="مجاني: بدون مدة، لا ينتهي - مناسب للانطلاقة الأولى";
      if(v==="months") planHint.textContent="بفلوس: اشتراك بالشهور";
      if(v==="days") planHint.textContent="بفلوس: اشتراك بالأيام";
    }
    planTypeInput.addEventListener("change", updatePlanFields); updatePlanFields();
    async function adminFetch(endpoint, options={}){
      const {apiUrl,secret}=saveConfig(); const cleanEndpoint=endpoint.startsWith("/")?endpoint:"/"+endpoint; const url=`${apiUrl}${cleanEndpoint}`;
      const headers={"x-admin-secret":secret, ...(options.body?{"Content-Type":"application/json"}:{}), ...(options.headers||{})};
      let response; try{ response=await fetch(url,{...options,headers}); }catch(networkErr){ throw new Error("تعذر الوصول إلى السيرفر. تحقق من صحة الرابط أو إعدادات CORS في السيرفر."); }
      const contentType=response.headers.get("content-type")||""; let data;
      if(contentType.includes("application/json")) data=await response.json(); else { const text=await response.text(); try{ data=JSON.parse(text);}catch{ data=text; } }
      if(!response.ok){ const msg=(data&&typeof data==="object"&&(data.message||data.error))||(typeof data==="string"&&data.trim())||`فشل الطلب برمز HTTP ${response.status}`; throw new Error(msg); }
      return data;
    }
    function normalizeShopsList(payload){ if(Array.isArray(payload))return payload; if(payload&&Array.isArray(payload.shops))return payload.shops; if(payload&&Array.isArray(payload.data))return payload.data; return []; }
    function getShopId(shop){ return shop.shopId ?? shop.id ?? shop._id ?? shop.code ?? ""; }
    function getShopName(shop){ return shop.shopName ?? shop.name ?? "بدون اسم"; }
    function getDeviceId(shop){ const val=shop.deviceId ?? shop.device_id ?? ""; return val?String(val):"غير مرتبط"; }
    function getSubscriptionInfo(shop){
      if(shop.planType==="free") return "مجاني";
      if(shop.months!==undefined&&shop.months!==null&&shop.months!=="") return `${shop.months} شهر`;
      if(shop.days!==undefined&&shop.days!==null&&shop.days!=="") return `${shop.days} يوم`;
      if(shop.expiresAt||shop.expiryDate){ const rawDate=shop.expiresAt||shop.expiryDate; const parsed=new Date(rawDate); return Number.isNaN(parsed.getTime())?String(rawDate):parsed.toLocaleDateString("en-GB"); }
      return "-";
    }
    function isShopActive(shop){ if(typeof shop.active==="boolean")return shop.active; if(typeof shop.isActive==="boolean")return shop.isActive; if(typeof shop.enabled==="boolean")return shop.enabled; if(typeof shop.status==="string") return ["active","enabled","open","true"].includes(shop.status.toLowerCase()); return true; }
    function escapeHtml(value){ return String(value??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
    function renderShops(shops){
      if(!shops.length){ shopsTableBody.innerHTML=`<tr><td colspan="7" style="text-align:center;color:var(--muted)">لا توجد محلات مسجلة حالياً.</td></tr>`; return; }
      shopsTableBody.innerHTML=shops.map((shop,index)=>{ const shopId=getShopId(shop); const shopName=getShopName(shop); const subInfo=getSubscriptionInfo(shop); const deviceId=getDeviceId(shop); const active=isShopActive(shop); const nextActive=!active; return `<tr><td>${index+1}</td><td><strong>${escapeHtml(shopName)}</strong></td><td class="ltr-input">${escapeHtml(shopId||"-")}</td><td class="ltr-input">${escapeHtml(subInfo)}</td><td class="ltr-input">${escapeHtml(deviceId)}</td><td><span class="pill ${active?"pill-active":"pill-inactive"}">${active?"نشط":"متوقف"}</span></td><td><div class="row-actions"><button type="button" class="${active?"btn-warning":"btn-success"}" onclick="handleStatusChange('${encodeURIComponent(String(shopId))}', ${nextActive})">${active?"إيقاف":"تفعيل"}</button><button type="button" class="btn-danger" onclick="handleResetDevice('${encodeURIComponent(String(shopId))}')">فك ارتباط الجهاز</button></div></td></tr>`; }).join("");
    }
    async function loadShops(){ try{ saveAndLoadBtn.disabled=true; setStatus("جاري الاتصال...","neutral"); const payload=await adminFetch("/api/admin/shops",{method:"GET"}); const shops=normalizeShopsList(payload); renderShops(shops); setStatus(`متصل (${shops.length})`,"ok"); }catch(err){ setStatus("خطأ في الاتصال","err"); showToast(err.message||"تعذر جلب المحلات",true); }finally{ saveAndLoadBtn.disabled=false; } }
    addShopForm.addEventListener("submit", async (e)=>{
      e.preventDefault();
      const shopName=document.getElementById("shopNameInput").value.trim();
      const planType=planTypeInput.value;
      const monthsRaw=document.getElementById("monthsInput").value.trim();
      const daysRaw=document.getElementById("daysInput").value.trim();
      const deviceIdRaw=document.getElementById("deviceIdInput").value.trim();
      if(!shopName){ showToast("يرجى إدخال اسم المحل (shopName).",true); return; }
      let bodyPayload={ shopName, planType, deviceId: deviceIdRaw?deviceIdRaw:null };
      if(planType==="months"){ const months=Number.parseInt(monthsRaw,10); if(!Number.isFinite(months)||months<1){ showToast("يرجى إدخال عدد شهور صحيح (1 فأكثر).",true); return; } bodyPayload.months=months; bodyPayload.days=null; }
      if(planType==="days"){ const days=Number.parseInt(daysRaw,10); if(!Number.isFinite(days)||days<1){ showToast("يرجى إدخال عدد أيام صحيح (1 فأكثر).",true); return; } bodyPayload.days=days; bodyPayload.months=1; }
      if(planType==="free"){ bodyPayload.months=1; bodyPayload.days=null; }
      try{ addShopBtn.disabled=true; await adminFetch("/api/admin/shops",{method:"POST",body:JSON.stringify(bodyPayload)}); addShopForm.reset(); planTypeInput.value="free"; updatePlanFields(); document.getElementById("monthsInput").value="1"; document.getElementById("daysInput").value="30"; showToast("تمت إضافة المحل بنجاح"); await loadShops(); }catch(err){ showToast(err.message||"تعذر إضافة المحل",true); }finally{ addShopBtn.disabled=false; }
    });
    async function handleStatusChange(encodedShopId,nextActive){ const shopId=decodeURIComponent(encodedShopId); if(!shopId){ showToast("معرف المحل غير متوفر.",true); return; } try{ await adminFetch(`/api/admin/shops/${encodeURIComponent(shopId)}/status`,{method:"PATCH",body:JSON.stringify({active:Boolean(nextActive)})}); showToast(nextActive?"تم تفعيل المحل بنجاح":"تم إيقاف المحل بنجاح"); await loadShops(); }catch(err){ showToast(err.message||"تعذر تحديث حالة المحل",true); } }
    async function handleResetDevice(encodedShopId){ const shopId=decodeURIComponent(encodedShopId); if(!shopId){ showToast("معرف المحل غير متوفر.",true); return; } if(!confirm("هل أنت متأكد من فك ارتباط الجهاز لهذا المحل؟")) return; try{ await adminFetch(`/api/admin/shops/${encodeURIComponent(shopId)}/reset-device`,{method:"PATCH"}); showToast("تم فك ارتباط الجهاز بنجاح"); await loadShops(); }catch(err){ showToast(err.message||"تعذر فك ارتباط الجهاز",true); } }
    window.handleStatusChange=handleStatusChange; window.handleResetDevice=handleResetDevice;
    saveAndLoadBtn.addEventListener("click", loadShops);
    toggleSecretBtn.addEventListener("click", ()=>{ adminSecretInput.type=adminSecretInput.type==="password"?"text":"password"; });
    (function init(){ const savedUrl=localStorage.getItem(STORAGE_KEYS.apiUrl); const savedSecret=localStorage.getItem(STORAGE_KEYS.secret); apiUrlInput.value=savedUrl||DEFAULT_API_URL; if(savedSecret) adminSecretInput.value=savedSecret; })();
  </script>
<script>(function(){var loc=location.href.replace(/#.*$/,"");var ATTR_NAMES=["data-product-id","data-productid","data-product_id","product-id","productid","product_id","data-source-entity-id","source-entity-id","source_entity_id","data-product","data-metadata","data-meta"];var DATASET_KEYS=["productId","productid","product_id","sourceEntityId","sourceentityid","source_entity_id","product","metadata","meta"];function readProductId(value){if(typeof value!=="string"||value.length===0)return null;if(/^[0-9]{6,}$/.test(value))return value;var match=value.match(/(?:product(?:_|-)?id|source(?:_|-)?entity(?:_|-)?id)["'=:\s]+([0-9]{6,})/i);return match?match[1]:null}function extractProductId(start){for(var node=start;node&&node!==document.body;node=node.parentElement){for(var i=0;i<ATTR_NAMES.length;i++){var attrValue=node.getAttribute&&node.getAttribute(ATTR_NAMES[i]);var attrProductId=readProductId(attrValue);if(attrProductId)return attrProductId}var dataset=node.dataset||null;if(dataset){for(var j=0;j<DATASET_KEYS.length;j++){var dataValue=dataset[DATASET_KEYS[j]];var dataProductId=readProductId(dataValue);if(dataProductId)return dataProductId}}}return null}function isInlineMediaSlotElement(node){return !!(node&&node.getAttribute&&node.getAttribute("data-clippy-inline-media-slot")!==null)}function findInlineMediaSlot(start){for(var node=start;node&&node!==document.body;node=node.parentElement){if(isInlineMediaSlotElement(node))return node}return null}function readInlineMediaUrl(node){if(!node)return null;return node.getAttribute&&((node.getAttribute("data-clippy-inline-media-url")||node.getAttribute("data-url")||node.getAttribute("data_url")))||node.href||null}function stripHash(url){return String(url).replace(/#.*$/,"")}function urlsMatch(a,b){if(!a||!b)return false;try{return stripHash(new URL(a,loc).href)===stripHash(new URL(b,loc).href)}catch(_){return stripHash(a)===stripHash(b)}}function isFirstPartyReelUrl(value){try{var url=new URL(value,loc);if(url.protocol!=="https:")return false;var host=url.hostname.toLowerCase();var supported=host==="instagram.com"||host.endsWith(".instagram.com")||host==="facebook.com"||host.endsWith(".facebook.com");return supported&&/\/reels?\//i.test(url.pathname)}catch(_){return false}}function isInlineMediaUrlClick(node,href){var slot=findInlineMediaSlot(node);if(!slot)return false;var slotUrl=readInlineMediaUrl(slot);if(slotUrl)return urlsMatch(href,slotUrl);return isFirstPartyReelUrl(href)}function findDataHref(start){for(var node=start;node&&node!==document.body;node=node.parentElement){if(node.getAttribute){var href=node.getAttribute("data-href")||node.getAttribute("data-url");if(href)return{href:href,node:node}}}return null}var nativeOpen=window.open;window.open=function(url){if(parent!==window&&typeof url==="string"&&/^https?:\/\//.test(url)){if(navigator.userActivation&&navigator.userActivation.isActive)parent.postMessage({type:"ecto:usercontent-link-click",href:url},"*");return null}return nativeOpen?nativeOpen.apply(window,arguments):null};document.addEventListener("click",function(e){var target=e.target instanceof Element?e.target:null;if(!target)return;if(parent===window)return;var a=target.closest?target.closest("a[href]"):null;if(a&&a.href&&/^https?:\/\//.test(a.href)&&a.href.replace(/#.*$/,"")!==loc){if(isInlineMediaUrlClick(a,a.href))return;var productId=extractProductId(target)||extractProductId(a);if(productId){e.preventDefault();parent.postMessage({type:"ecto-artifact-link-click",productId:productId},"*");return}e.preventDefault();parent.postMessage({type:"ecto:usercontent-link-click",href:a.href},"*");return}var dataHref=findDataHref(target);if(dataHref&&/^https?:\/\//.test(dataHref.href)&&dataHref.href.replace(/#.*$/,"")!==loc){if(isInlineMediaUrlClick(dataHref.node,dataHref.href))return;e.preventDefault();parent.postMessage({type:"ecto:usercontent-link-click",href:dataHref.href},"*")}},true)})();</script><script>(function(){var FOCUS_TYPE="ecto:artifact-focus-request";var CLOSE_TYPE="ecto:artifact-close-request";function focusArtifactDocument(){var body=document.body;if(!body)return;try{window.focus();}catch(e){}if(!body.hasAttribute("tabindex"))body.setAttribute("tabindex","-1");try{body.focus({preventScroll:true});}catch(e){try{body.focus();}catch(e2){}}}window.addEventListener("message",function(event){if(event.source!==window.parent)return;var data=event.data;if(!data||typeof data!=="object"||data.type!==FOCUS_TYPE)return;if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",focusArtifactDocument,{once:true});return;}focusArtifactDocument();});window.addEventListener("keydown",function(event){if(event.key!=="Escape")return;window.setTimeout(function(){if(event.defaultPrevented)return;window.parent.postMessage({type:CLOSE_TYPE},"*");},0);});})();</script></body>
</html>
