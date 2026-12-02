// AsansoR Connect — background service worker (v1.3)
// State model: `connected` (bool) + `method` ('direct'|'local') are stored
// separately. The chrome.proxy config is derived ONLY from these two keys,
// so the on/off state always reflects what the user toggled in the popup —
// never the system/browser proxy that may be controlled by other apps
// (v2rayN, Hiddify system-proxy mode, ...).
//
// IMPORTANT: applyProxy() is intentionally *uncached* — it always pushes the
// desired value or clears our own one. The MV3 service worker is killed after
// ~30s idle and any in-memory "last applied" cache is lost, while the proxy
// setting itself is persistent. Caching caused the bug where disconnecting
// left the proxy active (clear() was skipped as "no change" after a restart).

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

let state = { ...DEFAULTS };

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
      // settings API unavailable — ignore
      console.warn('[AsansoR] proxy settings API error:', e && e.message);
      finish();
    }
  });
}

function refreshBadge() {
  chrome.action.setBadgeText({ text: state.connected ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: state.connected ? '#22c55e' : '#64748b' });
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

chrome.storage.local.get(null, (s) => {
  state = { ...DEFAULTS, ...(s || {}) };
  migrate(s);
  applyProxy();
});

chrome.storage.onChanged.addListener((changes) => {
  for (const [k, v] of Object.entries(changes)) {
    if (k in state) state[k] = v.newValue;
  }
  applyProxy();
});

// Extra safety net: re-reconcile when the browser (and thus the worker) starts.
chrome.runtime.onStartup?.addListener(() => {
  chrome.storage.local.get(null, (s) => {
    state = { ...DEFAULTS, ...(s || {}) };
    applyProxy();
  });
});

// Proxy basic-auth (only for our HTTPS proxy, never for site logins)
chrome.webRequest.onAuthRequired.addListener(
  (details) => {
    if (!state.connected || state.method !== 'direct' || !state.username) return {};
    if (details.isProxy === false) return {};
    return { authCredentials: { username: state.username, password: state.password } };
  },
  { urls: ['<all_urls>'] },
  ['blocking']
);
