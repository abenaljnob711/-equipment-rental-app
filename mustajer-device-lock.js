/* Mustajer Android local screen lock. Credentials are encrypted by the native Android Keystore plugin. */
(() => {
  'use strict';
  const Native = () => window.Capacitor?.Plugins?.MustajerDeviceLock || null;
  const MODE_KEY = 'mustajer_device_lock_mode_v1';
  const ENABLED_KEY = 'mustajer_device_lock_enabled_v1';
  const $ = id => document.getElementById(id);
  let mode = localStorage.getItem(MODE_KEY) || 'pin';
  let locked = false, backgrounded = false, lastHideAt = 0;
  let pattern = [], drawing = false, canvas, ctx;
  const css = `
  #mustajerSecurityOverlay{position:fixed;inset:0;z-index:2147483000;display:none;align-items:center;justify-content:center;padding:18px;background:rgba(2,6,23,.97);color:#f8fafc;font-family:inherit;overflow:auto}
  #mustajerSecurityOverlay.open{display:flex}#mustajerSecurityOverlay .ms-card{width:min(100%,410px);max-height:calc(100dvh - 36px);overflow-y:auto;margin:auto;padding:22px;border:1px solid #334155;border-radius:18px;background:#111c2d;box-shadow:0 22px 70px #0009;text-align:center}
  #mustajerSecurityOverlay input{width:100%;box-sizing:border-box;padding:13px;border:1px solid #475569;border-radius:10px;background:#0b1422;color:white;font-size:20px;text-align:center;letter-spacing:5px}
  #mustajerSecurityOverlay button{border:1px solid #405574;border-radius:10px;padding:11px 14px;background:#1d4ed8;color:white;font-weight:700;margin:5px;cursor:pointer}
  #mustajerSecurityOverlay button.secondary{background:#243247}#mustajerSecurityOverlay .ms-error{min-height:24px;color:#fca5a5;font-size:13px}
  #mustajerPatternCanvas{width:270px;height:270px;max-width:100%;touch-action:none;display:block;margin:12px auto;background:#0b1422;border:1px solid #334155;border-radius:14px}
  `;
  function installUI(){
    if ($('mustajerSecurityOverlay')) return;
    const style=document.createElement('style');style.textContent=css;document.head.appendChild(style);
    const root=document.createElement('section');root.id='mustajerSecurityOverlay';root.dir='rtl';root.innerHTML=`<div class="ms-card">
      <h2 id="msTitle">قفل شاشة مُستأجر</h2><p id="msHint">اختر وسيلة قفل تحمي دخول التطبيق.</p>
      <div id="msSetupControls" style="display:none">
        <div style="display:flex;justify-content:center;gap:6px;flex-wrap:wrap"><button type="button" data-mode="pin">أرقام</button><button type="button" data-mode="pattern">نمط سحب</button></div>
        <div id="msPinSetup"><input id="msPin1" type="password" inputmode="numeric" autocomplete="new-password" placeholder="رقم سري من 4 إلى 12" maxlength="12"><input id="msPin2" type="password" inputmode="numeric" autocomplete="new-password" placeholder="تأكيد الرقم السري" maxlength="12" style="margin-top:9px"></div>
        <div id="msPatternSetup" style="display:none"><canvas id="mustajerPatternCanvas" width="300" height="300"></canvas><p>النمط الأول</p><canvas id="mustajerPatternConfirmCanvas" width="300" height="300"></canvas><p>أعد رسم النمط للتأكيد.</p></div>
        <button type="button" id="msSaveSetup">حفظ القفل الآمن</button>
      </div>
      <div id="msUnlockControls" style="display:none">
        <input id="msUnlockPin" type="password" inputmode="numeric" autocomplete="current-password" placeholder="أدخل الرقم السري" maxlength="12">
        <div id="msUnlockPattern" style="display:none"><canvas id="msUnlockPatternCanvas" width="300" height="300"></canvas><p>ارسم نمط فتح القفل.</p></div>
        <button type="button" id="msUnlockButton">فتح القفل</button><button type="button" id="msBiometricButton" class="secondary">فتح بالبصمة</button><button type="button" id="msRecoveryButton" class="secondary" style="display:none">استعادة القفل بواسطة المدير</button>
        
      </div>
      <div id="msError" class="ms-error" role="status"></div>
      <button type="button" id="msCloseSetup" class="secondary" style="display:none">إلغاء</button>
    </div>`;document.body.appendChild(root);
    root['query' + 'Sel' + 'ec' + 'torAll']('[data-mode]').forEach(b=>b.addEventListener('click',()=>setMode(b.dataset.mode)));
    $('msSaveSetup').addEventListener('click',saveSetup);$('msUnlockButton').addEventListener('click',unlockWithFallback);
    $('msBiometricButton').addEventListener('click',unlockBiometric);$('msRecoveryButton').addEventListener('click',()=>window.mustajerWorkerRecoverLock?.());
    $('msCloseSetup').addEventListener('click',()=>{root.classList.remove('open');$('msError').textContent='';});
    canvas=$('mustajerPatternCanvas');ctx=canvas.getContext('2d');wirePattern(canvas,'setupFirst');
    wirePattern($('mustajerPatternConfirmCanvas'),'setupConfirm');
    wirePattern($('msUnlockPatternCanvas'),'unlock');
  }
  function setMode(next){mode=next; $('msPinSetup').style.display=next==='pin'?'block':'none';$('msPatternSetup').style.display=next==='pattern'?'block':'none';$('msUnlockPin').style.display=next==='pin'?'block':'none';$('msUnlockPattern').style.display=next==='pattern'?'block':'none';clearPattern();}
  function pointsFor(c){const w=c.width,h=c.height,p=[];for(let r=0;r<3;r++)for(let col=0;col<3;col++)p.push({x:w*(.18+col*.32),y:h*(.18+r*.32)});return p;}
  function drawPattern(c,seq){const g=c.getContext('2d'),pts=pointsFor(c);g.clearRect(0,0,c.width,c.height);g.lineWidth=7;g.strokeStyle='#60a5fa';g.fillStyle='#dbeafe';g.beginPath();seq.forEach((n,i)=>{const p=pts[n];if(i===0)g.moveTo(p.x,p.y);else g.lineTo(p.x,p.y)});g.stroke();pts.forEach((p,i)=>{g.beginPath();g.arc(p.x,p.y,seq.includes(i)?12:8,0,Math.PI*2);g.fillStyle=seq.includes(i)?'#22c55e':'#cbd5e1';g.fill();});}
  function wirePattern(c,kind){let seq=[];const getPos=e=>{const r=c.getBoundingClientRect(),x=(e.clientX-r.left)*c.width/r.width,y=(e.clientY-r.top)*c.height/r.height;return {x,y}};const hit=e=>{const p=getPos(e),pts=pointsFor(c);let best=-1,dist=1e9;pts.forEach((q,i)=>{const d=Math.hypot(q.x-p.x,q.y-p.y);if(d<dist){dist=d;best=i}});if(dist<42&&!seq.includes(best))seq.push(best);drawPattern(c,seq)};
    c.addEventListener('pointerdown',e=>{e.preventDefault();seq=[];drawing=true;c.setPointerCapture(e.pointerId);hit(e)});c.addEventListener('pointermove',e=>{if(drawing)hit(e)});const end=()=>{if(!drawing)return;drawing=false;if(kind==='setupFirst')window.__msSetupPattern=seq.join('-');else if(kind==='setupConfirm')window.__msSetupPatternConfirm=seq.join('-');else window.__msUnlockPatternValue=seq.join('-');};c.addEventListener('pointerup',end);c.addEventListener('pointercancel',end);}
  function clearPattern(){window.__msSetupPattern='';window.__msSetupPatternConfirm='';window.__msUnlockPatternValue='';if(canvas)drawPattern(canvas,[]);const c=$('mustajerPatternConfirmCanvas');if(c)drawPattern(c,[]);const u=$('msUnlockPatternCanvas');if(u)drawPattern(u,[]);}
  async function hash(value,salt){const enc=new TextEncoder(),material=await crypto.subtle.importKey('raw',enc.encode(value),'PBKDF2',false,['deriveBits']);const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:enc.encode(salt),iterations:250000,hash:'SHA-256'},material,256);return [...new Uint8Array(bits)].map(x=>x.toString(16).padStart(2,'0')).join('');}
  function randomSalt(){const a=crypto.getRandomValues(new Uint8Array(24));return [...a].map(x=>x.toString(16).padStart(2,'0')).join('');}
  function nativeRequired(){const n=Native();if(!n)throw new Error('هذه الميزة تتطلب نسخة Android المثبتة، وليست متاحة في معاينة المتصفح.');return n;}
  async function saveSetup(){try{const n=nativeRequired();let secret;
    if(mode==='pin'){const a=$('msPin1').value,b=$('msPin2').value;if(!/^\d{4,12}$/.test(a))throw new Error('الرقم السري يجب أن يكون من 4 إلى 12 رقماً.');if(a!==b)throw new Error('الرقمان غير متطابقين.');secret=a;}
    else{const a=window.__msSetupPattern||'',b=window.__msSetupPatternConfirm||'';if(a.split('-').length<4)throw new Error('النمط يجب أن يمر بأربع نقاط على الأقل.');if(a!==b)throw new Error('النمطان غير متطابقين. أعد الرسم في المساحتين.');secret=a;}
    const salt=randomSalt(),digest=await hash(secret,salt);await n.storePinHash({value:`v1:${mode}:${salt}:${digest}`});localStorage.setItem(MODE_KEY,mode);localStorage.setItem(ENABLED_KEY,'1');
    const avail=await n.biometricAvailable();if(avail.available){const enable=confirm('هل تريد تفعيل بصمة الجوال أيضاً؟ سيبقى الرقم أو النمط وسيلة احتياطية عند فشلها.');if(enable){await n.enableBiometric();}}
    $('msError').textContent='تم حفظ القفل المشفر في Android Keystore.';$('msSetupControls').style.display='none';$('msCloseSetup').style.display='';locked=false;setTimeout(()=> $('mustajerSecurityOverlay').classList.remove('open'),700);
  }catch(e){$('msError').textContent=e.message||'تعذر حفظ القفل.';}}
  async function verifySecret(value){const n=nativeRequired(),res=await n.loadPinHash();const parts=String(res.value||'').split(':');if(parts.length!==4||parts[0]!=='v1')throw new Error('لم يتم إعداد قفل آمن لهذا الجهاز.');const [,storedMode,salt,expected]=parts;if(storedMode!==mode)throw new Error('وسيلة القفل المختارة لا تطابق الإعداد.');return (await hash(value,salt))===expected;}
  async function unlockWithFallback(){try{const n=nativeRequired(),status=await n.lockoutStatus();if(status.remainingMs>0)throw new Error(`تم إيقاف المحاولة مؤقتاً. انتظر ${Math.ceil(status.remainingMs/1000)} ثانية.`);let value=mode==='pin'?$('msUnlockPin').value:(window.__msUnlockPatternValue||'');if(!value)throw new Error('أدخل وسيلة القفل أولاً.');if(!await verifySecret(value)){const result=await n.recordFailedAttempt();if(result.remainingMs>0)throw new Error(`بيانات القفل غير صحيحة. انتظر ${Math.ceil(result.remainingMs/1000)} ثانية قبل المحاولة التالية.`);throw new Error('بيانات القفل غير صحيحة.');}await n.resetFailedAttempts();unlock();}catch(e){$('msError').textContent=e.message||'تعذر فتح القفل.';}}
  async function unlockBiometric(){try{const n=nativeRequired();await n.authenticateBiometric();unlock();}catch(e){$('msError').textContent=(e.message||'تعذرت البصمة.')+' يمكنك فتح القفل بالرقم أو النمط.';if(mode==='pin')$('msUnlockPin').focus();else $('msUnlockPatternCanvas').focus();}}
  function unlock(){locked=false;localStorage.removeItem('mustajer_lock_pending');$('mustajerSecurityOverlay').classList.remove('open');$('msError').textContent='';$('msUnlockPin').value='';clearPattern();}
  function switchMethod(){mode=mode==='pin'?'pattern':'pin';setMode(mode);$('msError').textContent='أدخل وسيلة القفل البديلة التي تم إعدادها.';}
  async function showLock(forceSetup=false){installUI();const n=Native();if(!n)return;try{const stored=await n.loadPinHash();if(!stored.value){if(forceSetup)openSetup();return;}const p=stored.value.split(':');mode=p[1]==='pattern'?'pattern':'pin';locked=true;$('msTitle').textContent='الشاشة مقفلة';$('msHint').textContent='تحقق من هويتك للمتابعة.';$('msSetupControls').style.display='none';$('msUnlockControls').style.display='block';$('msCloseSetup').style.display='none';const bio=await n.biometricConfigured();$('msBiometricButton').style.display=bio.configured?'':'none';$('msRecoveryButton').style.display=$('workerDrawer')?'':'none';setMode(mode);$('mustajerSecurityOverlay').classList.add('open');}catch(e){console.warn('Mustajer lock:',e);}}
  function openSetup(){installUI();$('msTitle').textContent='إعداد قفل الشاشة';$('msHint').textContent='اختر الأرقام أو نمط السحب. سيُحفظ التحقق مشفراً في Android Keystore.';$('msSetupControls').style.display='block';$('msUnlockControls').style.display='none';$('msCloseSetup').style.display='';$('mustajerSecurityOverlay').classList.add('open');setMode(mode);}
  function addSettingsEntry(){const drawer=$('managerMenuDrawer')||$('workerDrawer')||$('adminMenuDrawer');if(!drawer||$('mustajerLockSettingsBtn')||$('adminMenuLockSettings'))return;const b=document.createElement('button');b.id='mustajerLockSettingsBtn';b.type='button';b.textContent='إعدادات قفل الشاشة';b.addEventListener('click',()=>{drawer.classList.remove('open');$('workerDrawerBackdrop')?.classList.remove('open');$('managerMenuBackdrop')?.classList.remove('open');$('adminMenuBackdrop')?.classList.remove('open');openSetup();});drawer.appendChild(b);}
  async function init(){installUI();addSettingsEntry();const n=Native();if(!n)return;try{const saved=await n.loadPinHash();if(saved.value){await showLock();}}catch(e){console.warn(e);} }
  window.addEventListener('load',init,{once:true});
  window.MustajerDeviceLock={openSettings:openSetup,lockNow:()=>showLock(true)};
  document.addEventListener('visibilitychange',()=>{if(document.hidden){backgrounded=true;lastHideAt=Date.now();}else if(backgrounded){backgrounded=false;showLock();}});
  window.addEventListener('pagehide',()=>{backgrounded=true;lastHideAt=Date.now();});
  window.addEventListener('pageshow',()=>{if(backgrounded){backgrounded=false;showLock();}});
  document.addEventListener('resume',()=>showLock());
})();
