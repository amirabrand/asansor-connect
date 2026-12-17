// AsansoR Connect — popup logic (v1.4)
// v1.3: promise-based proxy set/get with lastError + levelOfControl surfaced
// to the user, plus one automatic re-apply when the read-back shows the
// setting did not stick.
// v1.4: update check against the shop server (reached directly, *.ir is
// bypassed by the proxy rules, so the banner works even while connected).
const HOST = 'us.asansor.online';
const PORT = 8446;
const EXIT_IP = '23.95.132.39';
const BOT_URL = 'https://t.me/asansorvpn_bot';
const EXT_VERSION = '1.4.0';
const UPDATE_CHECK_URL = 'https://abaronline.ir/shop/files/asansor-connect-version.json';

const DEFAULTS_POPUP = {
  connected: false, method: 'direct', username: '', password: '', localPort: 10808, subUrl: '',
  lastProbe: null
};

const $ = (id) => document.getElementById(id);

let cfgLinks = [];

function b64utf8(b64) {
  const bin = atob(b64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder('utf-8').decode(bytes);
}

function parseLinks(text) {
  let raw = (text || '').trim();
  if (!raw) return [];
  if (!/^(vless|vmess|trojan|ss):/im.test(raw)) {
    try { raw = b64utf8(raw); } catch (e) { /* not base64 */ }
  }
  return raw.split(/\r?\n/).map((s) => s.trim())
    .filter((l) => /^(vless|vmess|trojan|ss):/i.test(l));
}

function linkName(l) {
  try {
    if (l.toLowerCase().startsWith('vmess://')) {
      const j = JSON.parse(b64utf8(l.slice(8)));
      return j.ps || j.remarks || 'VMess';
    }
    const i = l.indexOf('#');
    if (i >= 0) {
      const name = decodeURIComponent(l.slice(i + 1));
      return name || 'config';
    }
    return 'config';
  } catch (e) { return 'config'; }
}

// Clean credentials: strip whitespace and invisible RTL/zero-width marks that
// sneak in when copying codes from Telegram on RTL (Persian) devices.
function cleanCred(v) {
  return (v || '').replace(/[\s\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function checkedMethod() {
  const r = document.querySelector('input[name="mode"]:checked');
  return r ? r.value : 'direct';
}

function readInputs() {
  return {
    method: checkedMethod(),
    username: cleanCred($('username').value),
    password: cleanCred($('password').value),
    localPort: parseInt($('localPort').value, 10) || 10808,
    subUrl: $('subUrl').value.trim()
  };
}

// Persist method + inputs WITHOUT touching the connection state.
function saveSettings(cb) {
  chrome.storage.local.set(readInputs(), () => { (cb || refresh)(); });
}

function setStatus(connected, text, cls) {
  $('connState').textContent = text;
  $('connState').style.color = cls || (connected ? '#86efac' : '#fda4af');
  $('badge').textContent = connected ? 'وصل' : 'قطع';
  $('badge').classList.toggle('on', connected);
  const btn = $('btnToggle');
  btn.textContent = connected ? 'قطع اتصال' : 'اتصال';
  btn.classList.toggle('disconnect', connected);
  btn.disabled = false; // the master switch must ALWAYS be clickable
}

function showProbe(html, ok) {
  const el = $('probeLine');
  if (!el) return;
  el.innerHTML = html || '';
  el.classList.toggle('p_ok', ok === true);
  el.classList.toggle('p_err', ok === false);
  el.classList.toggle('p_wait', ok === undefined);
}

// ---------- chrome.proxy.settings helpers (promise + lastError capture) ----------
function directValue() {
  return {
    mode: 'fixed_servers',
    rules: {
      singleProxy: { scheme: 'https', host: HOST, port: PORT },
      bypassList: ['localhost', '127.0.0.1', '<local>', '*.ir']
    }
  };
}

function localValue(localPort) {
  return {
    mode: 'fixed_servers',
    rules: {
      singleProxy: { scheme: 'socks5', host: '127.0.0.1', port: localPort || 10808 },
      bypassList: ['localhost', '127.0.0.1', '<local>']
    }
  };
}

function lastErrMsg() {
  const le = chrome.runtime.lastError;
  return le ? String(le.message || le) : null;
}

function proxySet(value) {
  return new Promise((res) => {
    try {
      chrome.proxy.settings.set({ value: value, scope: 'regular' }, () => res(lastErrMsg()));
    } catch (e) { res('exception: ' + ((e && e.message) || e)); }
  });
}

function proxyClear() {
  return new Promise((res) => {
    try {
      chrome.proxy.settings.clear({ scope: 'regular' }, () => res(lastErrMsg()));
    } catch (e) { res('exception: ' + ((e && e.message) || e)); }
  });
}

function proxyGetFull() {
  return new Promise((res) => {
    try {
      chrome.proxy.settings.get({}, (cfg) => res({ err: lastErrMsg(), cfg: cfg || null }));
    } catch (e) { res({ err: 'exception: ' + ((e && e.message) || e), cfg: null }); }
  });
}

// True when THIS extension effectively controls Chrome's proxy with our config.
function isOurs(cfg) {
  return !!(cfg && cfg.levelOfControl === 'controlled_by_this_extension' &&
    cfg.value && cfg.value.mode === 'fixed_servers' &&
    cfg.value.rules && cfg.value.rules.singleProxy &&
    cfg.value.rules.singleProxy.host === HOST && cfg.value.rules.singleProxy.port === PORT);
}

// Push the proxy config from the popup too, so the toggle works instantly even
// before the MV3 service worker wakes up (background re-applies the same value
// idempotently on its own). Resolves with a technical error string, null=ok.
async function pushProxy(connected, method, localPort) {
  if (connected) {
    return proxySet(method === 'local' ? localValue(localPort) : directValue());
  }
  // clear() removes only the value set by THIS extension
  return proxyClear();
}

// Push + read-back verify, one retry. A plain set() can silently lose control
// (policy lock, another extension) — verification is what exposes the truth.
async function applyWithVerify(method, localPort) {
  let setErr = await pushProxy(true, method, localPort);
  let check = await proxyGetFull();
  if (!isOurs(check.cfg) && !setErr) {
    setErr = await pushProxy(true, method, localPort);
    check = await proxyGetFull();
  }
  return { ok: isOurs(check.cfg), cfg: check.cfg, setErr: setErr || check.err };
}

// Human-readable description of who currently controls Chrome's proxy.
function controlLabel(c) {
  switch (c) {
    case 'controlled_by_this_extension': return 'کنترل با AsansoR';
    case 'controlled_by_other_extensions': return 'کنترل با اکستنشن/برنامهٔ دیگری';
    case 'not_controllable': return 'قفل‌شده با سیاست مدیریتی/سیستم';
    case 'controllable_by_this_extension': return 'بدون کنترل‌کنندهٔ فعال';
    default: return 'وضعیت کنترل: ' + (c || 'نامشخص');
  }
}

function describeController(cfg) {
  if (!cfg || !cfg.value) return 'نامشخص';
  const v = cfg.value;
  if (v.mode !== 'fixed_servers') {
    return 'هیچ پروکسی فعالی نیست (حالت کروم: <b dir="ltr">' + v.mode +
      '</b> — ' + controlLabel(cfg.levelOfControl) + ')';
  }
  const sp = (v.rules && v.rules.singleProxy) || {};
  const hp = sp.host ? ('<b dir="ltr">' + sp.host + (sp.port ? ':' + sp.port : '') + '</b>') : 'نامشخص';
  return controlLabel(cfg.levelOfControl) + ' → ' + hp;
}

// Detailed failure card for "proxy not applied" with the exact reason.
function notAppliedHtml(r) {
  const ctl = r.cfg ? String(r.cfg.levelOfControl || '') : '';
  let html = 'تنظیم پروکسی AsansoR روی کروم اعمال نشده ❌<br>وضعیت فعلی: ' +
    describeController(r.cfg) + '<br>';
  if (r.setErr) {
    html += 'خطای فنی کروم: <b dir="ltr">[' + escapeHtml(String(r.setErr)) + ']</b><br>';
  }
  if (ctl === 'not_controllable') {
    html += 'کروم اجازهٔ تغییر پروکسی نمی‌دهد — معمولاً اثر سیاست مدیریتی، آنتی‌ویروس یا ابزارهای مدیریت اینترنت است.<br>';
  } else if (ctl === 'controlled_by_other_extensions') {
    html += 'یک اکستنشن دیگر کنترل را گرفته — در <code dir="ltr">chrome://extensions</code> غیرفعالش کنید.<br>';
  } else {
    html += 'اکستنشن‌های VPN دیگر را در <code dir="ltr">chrome://extensions</code> غیرفعال کنید، اگر برنامه‌ای مثل v2rayN/Hiddify روشن است خاموشش کنید، سپس یک‌بار «قطع اتصال» و دوباره «اتصال» بزنید.<br>';
  }
  html += 'اگر باز هم همین پیام آمد، کل پیام قرمز بالا را برای پشتیبانی بفرستید.';
  return html;
}

function storageGet() {
  return new Promise((res) => chrome.storage.local.get(DEFAULTS_POPUP, res));
}

// ---------- update check (silent, once per popup open) ----------
let updChecked = false;

function newerVersion(remote, local) {
  const a = String(remote || '').split('.').map((n) => parseInt(n, 10) || 0);
  const b = String(local || '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

async function checkUpdate() {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(UPDATE_CHECK_URL, { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(timer);
    const j = await r.json();
    if (j && newerVersion(j.version, EXT_VERSION)) {
      const a = $('updLink');
      if (a) a.href = j.url || BOT_URL;
      const b = $('updBanner');
      if (b) b.classList.remove('hidden');
    }
  } catch (e) { /* offline / file missing — stay silent */ }
}

// ---------- connectivity probe (fetch goes through the browser proxy) ----------
let probing = false;

async function probe(auto) {
  if (probing) return;
  probing = true;
  const btn = $('btnTest');
  if (btn) { btn.disabled = true; btn.textContent = 'در حال تست…'; }
  showProbe('در حال تست اتصال از طریق سرور…', undefined);

  const s = await storageGet();
  const method = s.method || 'direct';

  // The probe is only meaningful while the extension is actually connected.
  if (!s.connected) {
    showProbe('اکستنشن قطع است — اول دکمهٔ «اتصال» را بزنید، بعد تست بگیرید.', false);
    if (btn) { btn.disabled = false; btn.textContent = '🔌 تست اتصال'; }
    probing = false;
    return;
  }

  // Direct mode: verify the extension REALLY controls Chrome's proxy before
  // anything else. If not, re-apply once; if it still fails, show exactly who
  // is blocking (policy / another extension) plus Chrome's raw error.
  if (method === 'direct') {
    const g = await proxyGetFull();
    if (!isOurs(g.cfg)) {
      showProbe('پروکسی اعمال نشده — در حال تلاش دوباره…', undefined);
      const r = await applyWithVerify(method, s.localPort);
      if (!r.ok) {
        showProbe(notAppliedHtml(r), false);
        chrome.storage.local.set({ lastProbe: { ok: false, ip: '', ts: Date.now() } });
        if (!auto) setStatus(true, 'وصل — اما پروکسی اعمال نشده ⚠️', '#fbbf24');
        if (btn) { btn.disabled = false; btn.textContent = '🔌 تست اتصال'; }
        probing = false;
        return;
      }
      showProbe('پروکسی AsansoR دوباره اعمال شد ✅ — ادامهٔ تست…', undefined);
    }
  }

  let ip = '';
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch('https://api.ipify.org/', { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(timer);
    ip = (await r.text() || '').trim();
    if (method === 'local') {
      // via the user's own local core, ANY exit IP means their core works
      showProbe('اتصال از طریق هستهٔ محلی شما برقرار است ✅ — IP خروجی: <b dir="ltr">' + (ip || '؟') + '</b>' +
        '<br><span dir="rtl">(این IP مال برنامهٔ خودتان است؛ خروجی سرور AsansoR فقط در حالت «اتصال مستقیم» دیده می‌شود)</span>', true);
      chrome.storage.local.set({ lastProbe: { ok: true, ip: ip, ts: Date.now() } });
    } else if (ip === EXIT_IP) {
      showProbe('اتصال سالم است ✅ — IP خروجی سرور: <b dir="ltr">' + ip + '</b>', true);
      chrome.storage.local.set({ lastProbe: { ok: true, ip: ip, ts: Date.now() } });
    } else if (ip) {
      showProbe('پروکسی AsansoR اعمال است اما IP خروجی (<b dir="ltr">' + ip + '</b>) سرور ما نیست ⚠️ یک‌بار «قطع اتصال» و دوباره «اتصال» بزنید؛ اگر تکرار شد از ربات اطلاعات را دوباره وارد کنید.', false);
      chrome.storage.local.set({ lastProbe: { ok: false, ip: ip, ts: Date.now() } });
    } else {
      showProbe('پاسخ خالی از سرور تست — دوباره تلاش کنید.', false);
    }
  } catch (e) {
    const hint = method === 'local'
      ? 'هستهٔ محلی (v2rayN/Hiddify) روشن نیست یا پورت اشتباه است — برنامه را باز کنید و پورت SOCKS را با عدد داخل اکستنشن مقایسه کنید.'
      : 'اینترنت مرورگر از طریق پروکسی رد شد.<br>بررسی کنید: ۱) نام کاربری و رمز دقیقاً مثل چیزی که ربات فرستاده ۲) پروکسی سیستمی v2rayN/Hiddify خاموش باشد ۳) چند لحظه بعد دوباره «تست اتصال» بزنید.';
    showProbe('تست ناموفق ❌ — ' + hint, false);
    chrome.storage.local.set({ lastProbe: { ok: false, ip: '', ts: Date.now() } });
    if (!auto) setStatus(true, 'وصل — اما تست ناموفق ⚠️', '#fbbf24');
  }
  probing = false;
  if (btn) { btn.disabled = false; btn.textContent = '🔌 تست اتصال'; }
}

function refresh() {
  chrome.storage.local.get(DEFAULTS_POPUP, (s) => {
    const connected = !!s.connected;
    const method = s.method || 'direct';

    $('username').value = s.username || '';
    $('password').value = s.password || '';
    $('localPort').value = s.localPort || 10808;
    $('subUrl').value = s.subUrl || '';
    document.querySelectorAll('input[name="mode"]').forEach((r) => {
      r.checked = r.value === method;
    });
    $('credCard').style.display = method === 'local' ? 'none' : 'block';

    // Status reflects OUR extension state, not whatever proxy the browser
    // currently falls back to (system proxy of v2rayN/Hiddify etc.).
    setStatus(connected, connected ? 'وصل ✅' : 'قطع ❌');
    showProbe('', undefined);

    // Detect a foreign fixed proxy (system proxy from v2rayN/Hiddify/…).
    // NOTE: ChromeSetting.get() does NOT accept `scope` (only set/clear do).
    try {
      chrome.proxy.settings.get({}, (cfg) => {
        const controlled = !!(cfg && cfg.levelOfControl === 'controlled_by_this_extension');
        const foreignFixed = !!(cfg && cfg.value && cfg.value.mode === 'fixed_servers' && !controlled);
        const warn = $('sysWarn');
        if (warn) warn.classList.toggle('hidden', !foreignFixed);
      });
    } catch (e) { /* API mismatch — never break refresh() */ }

    // silent live-check when opening an already-connected popup
    if (connected) probe(true);
    if (!updChecked) { updChecked = true; checkUpdate(); }
  });
}

$('btnToggle').addEventListener('click', () => {
  chrome.storage.local.get(DEFAULTS_POPUP, async (s) => {
    if (s.connected) {
      await pushProxy(false);
      chrome.storage.local.set({ connected: false, lastProbe: null }, () => refresh());
      return;
    }
    // Connect: persist the inputs too, then flip the master switch.
    const inp = readInputs();
    if (inp.method === 'direct') {
      if (!inp.username || !inp.password) {
        alert('نام کاربری و رمز را از ربات دریافت و وارد کنید، سپس دکمه اتصال را بزنید.');
        return;
      }
      if (!/^u\d+$/.test(inp.username)) {
        alert('نام کاربری درست نیست — باید به شکل u123456789 باشد (همان که ربات با کادر کد فرستاده). از ربات منوی «🧩 اکستنشن کروم» را باز کنید و دوباره کپی کنید.');
        return;
      }
    }
    await pushProxy(true, inp.method, inp.localPort);
    chrome.storage.local.set({ connected: true, ...inp }, () => {
      refresh();
      probe(false); // honest status: verify the tunnel really works
    });
  });
});

$('btnTest').addEventListener('click', () => probe(false));

$('btnSave').addEventListener('click', () => saveSettings());
document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', () => saveSettings()));
$('localPort').addEventListener('change', () => saveSettings());

$('btnFetch').addEventListener('click', async () => {
  const url = $('subUrl').value.trim();
  if (!/^https?:\/\//i.test(url)) {
    alert('لینک اشتراک معتبر نیست — از منوی «اشتراک‌های من» در ربات کپی کنید.');
    return;
  }
  const btn = $('btnFetch');
  btn.textContent = 'در حال دریافت…';
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'v2rayNG/1.9.16' } });
    const text = await r.text();
    cfgLinks = parseLinks(text);
    $('cfgCount').textContent = String(cfgLinks.length);
    const list = $('cfgList');
    list.innerHTML = '';
    cfgLinks.forEach((l) => {
      const li = document.createElement('li');
      li.textContent = '• ' + linkName(l);
      li.title = linkName(l);
      list.appendChild(li);
    });
    $('subInfo').classList.toggle('hidden', cfgLinks.length === 0);
  } catch (e) {
    alert('دریافت اشتراک ناموفق بود: ' + e.message);
  }
  btn.textContent = 'نمایش کانفیگ‌ها';
});

$('btnCopy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(cfgLinks.join('\n'));
    $('btnCopy').textContent = 'کپی شد ✅';
    setTimeout(() => { $('btnCopy').textContent = 'کپی همه کانفیگ‌ها'; }, 1500);
  } catch (e) {
    alert('کپی ناموفق بود');
  }
});

document.addEventListener('DOMContentLoaded', refresh);
refresh();
