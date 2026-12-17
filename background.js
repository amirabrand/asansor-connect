// AsansoR Connect — background service worker (v1.4)
// State model (unchanged since v1.3): `connected` (bool) + `method`
// ('direct'|'local') are stored separately and the chrome.proxy config is
// derived ONLY from these keys. applyProxy() is intentionally *uncached* —
// the MV3 worker is killed after ~30s idle while the proxy setting itself is
// persistent, so caching "last applied" caused stuck proxies after restarts.
//
// v1.4 — disconnect fixes:
//  1. AUTH COLD-START RACE: when the worker is woken BY the onAuthRequired
//     event itself, the in-memory state was still empty -> auth failed ->
//     user looked disconnected. The handler now answers from memory when warm
//     and otherwise reads chrome.storage (async blocking is supported for
//     onAuthRequired with the webRequestAuthProvider permission).
//  2. WATCHDOG (chrome.alarms, every minute): if another app/extension took
//     over the proxy, our config is re-applied automatically (self-heal).
//  3. HEALTH MONITOR (every ~5 min): a tiny fetch goes through the tunnel;
//     after 2 consecutive failures the badge turns orange (⚠) so a dead
//     tunnel is visible without opening the popup.
//  4. Reconciliation on startup + install; proxy errors are logged.

const HOST = 'us.asansor.online';
const PORT = 8446;

const DEFAULTS = {
  connected: false,   // master switch controlled by the popup toggle button
  method: 'direct',   // 'direct' = AsansoR https proxy | 'local' = local core (socks5)
  username: '',
  password: '',
  localPort: 10808,
  subUrl: ''
};
// Only these storage keys re-apply the proxy. lastHealth/lastProbe writes
// must NOT trigger applyProxy (v1.3 re-applied on every storage change).
const WATCH_KEYS = new Set(Object.keys(DEFAULTS));

const HEALTH_EVERY_MS = 5 * 60 * 1000;  // tunnel health probe interval
const HEALTH_TIMEOUT_MS = 8000;
const HEALTH_RECENT_MS = 10 * 60 * 1000;

let state = { ...DEFAULTS };
let health = null;      // mirror of storage.lastHealth: {ok, ts, ip, fails}
let lastHeal = 0;       // throttle for proxy self-heal (30 s)
let lastHealthRun = 0;  // throttle for the health probe

function proxyValue() {
  if (!state.connected) return null;
  if (state.method === 'direct') {
    return {
      mode: 'fixed_servers',
      rules: {
        singleProxy: { scheme: 'https', host: HOST, port: PORT },
        bypassList: ['localhost', '127.0.0.1', '<local>', '*.ir']
      }
    };
  }
  // local core
  const port = parseInt(state.localPort, 10) || 10808;
  return {
    mode: 'fixed_servers',
    rules: {
      singleProxy: { scheme: 'socks5', host: '127.0.0.1', port: port },
      bypassList: ['localhost', '127.0.0.1', '<local>']
    }
  };
}

function applyProxy() {
  refreshBadge();
  // Always read the FRESH storage state: the popup may have flipped the switch
  // while a previous apply was still in flight (fast disconnect→connect taps).
  chrome.storage.local.get(['connected', 'method', 'localPort'], (st) => {
    state = {
      ...state,
      connected: !!(st && st.connected),
      method: (st && st.method) || 'direct',
      localPort: (st && parseInt(st.localPort, 10)) || 10808
    };
    const value = proxyValue();
    const finish = () => {
      // Post-check: if storage changed while our set/clear was in flight, run
      // again with the new state so a stale clear() can never kill a fresh
      // set() — and vice versa. This closes the toggle race for good.
      chrome.storage.local.get(['connected', 'method', 'localPort'], (st2) => {
        const changed = !!st2.connected !== !!state.connected ||
          ((st2 && st2.method) || 'direct') !== state.method ||
          ((st2 && parseInt(st2.localPort, 10)) || 10808) !== state.localPort;
        if (changed) applyProxy();
        else refreshBadge();
      });
    };
    try {
      if (value) {
        chrome.proxy.settings.set({ value: value, scope: 'regular' }, () => {
          if (chrome.runtime.lastError) {
            console.warn('[AsansoR] proxy.set failed:', chrome.runtime.lastError.message);
          }
          finish();
        });
      } else {
        // clear() removes only the value set by THIS extension — a proxy from
        // the user, system or another extension is never touched.
        chrome.proxy.settings.clear({ scope: 'regular' }, () => {
          if (chrome.runtime.lastError) {
            console.warn('[AsansoR] proxy.clear failed:', chrome.runtime.lastError.message);
          }
          finish();
        });
      }
    } catch (e) {
      console.warn('[AsansoR] proxy settings API error:', e && e.message);
      finish();
    }
  });
}

// Badge: '' = off, 'ON' green = connected & healthy, '⚠' orange = the tunnel
// failed its last 2 health probes (setting is ON but traffic does not pass).
function refreshBadge() {
  const degraded = state.connected && health && health.ok === false &&
    (health.fails || 0) >= 2 && (Date.now() - (health.ts || 0)) < HEALTH_RECENT_MS;
  chrome.action.setBadgeText({ text: state.connected ? (degraded ? '⚠' : 'ON') : '' });
  chrome.action.setBadgeBackgroundColor({
    color: degraded ? '#f59e0b' : (state.connected ? '#22c55e' : '#64748b')
  });
}

function migrate(s) {
  // v1.0 stored a single `mode` key ('off'|'direct'|'local').
  if (s && typeof s.mode === 'string' && typeof s.connected === 'undefined') {
    state.method = s.mode === 'local' ? 'local' : 'direct';
    state.connected = s.mode !== 'off';
    chrome.storage.local.remove('mode');
    chrome.storage.local.set({ connected: state.connected, method: state.method });
  }
}

function reconcile() {
  chrome.storage.local.get(null, (s) => {
    state = { ...DEFAULTS };
    for (const k of WATCH_KEYS) if (s && k in s) state[k] = s[k];
    health = (s && s.lastHealth) || null;
    migrate(s);
    applyProxy();
  });
}

chrome.storage.onChanged.addListener((changes) => {
  let proxyKeys = false;
  for (const [k, v] of Object.entries(changes)) {
    if (k === 'lastHealth') { health = v.newValue || null; refreshBadge(); continue; }
    if (WATCH_KEYS.has(k)) { state[k] = v.newValue; proxyKeys = true; }
  }
  if (proxyKeys) applyProxy();
});

chrome.runtime.onStartup?.addListener(reconcile);
chrome.runtime.onInstalled?.addListener(() => {
  chrome.alarms?.create('asansor-watchdog', { delayInMinutes: 0.3, periodInMinutes: 1 });
  reconcile();
});

// ------------------------------------------------------- watchdog + health
function proxyIsOursCfg(cfg, method) {
  if (!cfg || cfg.levelOfControl !== 'controlled_by_this_extension') return false;
  const v = cfg.value;
  if (!v || v.mode !== 'fixed_servers' || !v.rules || !v.rules.singleProxy) return false;
  const sp = v.rules.singleProxy;
  if (method === 'local') return sp.host === '127.0.0.1';
  return sp.host === HOST && sp.port === PORT;
}

async function watchdog() {
  const st = await chrome.storage.local.get(['connected', 'method', 'username']);
  if (!st || !st.connected) return;

  // 1. Self-heal: another extension/app may have stolen proxy control while
  //    we were asleep. Verify and re-apply (throttled to once per 30 s).
  if (st.method !== 'local' && st.username) {
    try {
      const cfg = await chrome.proxy.settings.get({});
      if (!proxyIsOursCfg(cfg, st.method) && Date.now() - lastHeal > 30000) {
        lastHeal = Date.now();
        console.warn('[AsansoR] proxy control lost — re-applying (self-heal)');
        applyProxy();
      }
    } catch (e) { /* settings API unavailable */ }
  }

  // 2. Tunnel health probe every ~5 minutes (fetch goes through the proxy).
  if (Date.now() - lastHealthRun < HEALTH_EVERY_MS) return;
  lastHealthRun = Date.now();
  let ok = false, ip = '';
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), HEALTH_TIMEOUT_MS);
    const r = await fetch('https://api.ipify.org/', { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(timer);
    ip = ((await r.text()) || '').trim();
    ok = !!ip;
  } catch (e) { ok = false; }
  const fails = ok ? 0 : ((health && health.fails) || 0) + 1;
  health = { ok: ok, ts: Date.now(), ip: ip, fails: fails };
  chrome.storage.local.set({ lastHealth: health }); // listener refreshes the badge
}

chrome.alarms?.create('asansor-watchdog', { delayInMinutes: 0.3, periodInMinutes: 1 });
chrome.alarms?.onAlarm.addListener((a) => {
  if (a && a.name === 'asansor-watchdog') watchdog();
});

// Surface proxy resolution errors in the service worker log (support aid).
chrome.proxy?.onProxyError?.addListener((err) => {
  console.warn('[AsansoR] onProxyError:', err && (err.details || err.message || err));
});

// ------------------------------------------------------- proxy basic-auth
// Only for our HTTPS proxy, never for site logins. Warm worker: answer from
// memory (zero latency). Cold worker (woken by THIS event): the promise path
// reads storage — this is the v1.3 disconnect bug fix.
chrome.webRequest.onAuthRequired.addListener(
  (details) => {
    if (details.isProxy === false) return {};
    if (state.connected && state.method === 'direct' && state.username) {
      return { authCredentials: { username: state.username, password: state.password || '' } };
    }
    return chrome.storage.local.get(['connected', 'method', 'username', 'password']).then((st) => {
      if (!st || !st.connected || (st.method || 'direct') !== 'direct' || !st.username) return {};
      return { authCredentials: { username: st.username, password: st.password || '' } };
    });
  },
  { urls: ['<all_urls>'] },
  ['blocking']
);

reconcile();
