'use strict';

const fs = require('fs');
const path = require('path');

const CONFIG_FILE = 'qbittorrent.json';
const DEFAULT_CONFIG = {
  url: '',
  username: '',
  password: '',
  category: '',
  savePath: '',
};

function configPath(dataDir) {
  return path.join(dataDir, CONFIG_FILE);
}

function normalizeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (_err) {
    throw new Error('qBittorrent WebUI URL is not valid (example: http://127.0.0.1:8080)');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('qBittorrent WebUI URL must start with http:// or https://');
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

function loadConfig(dataDir) {
  const file = configPath(dataDir);
  let stored = {};
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') stored = parsed;
    }
  } catch (_err) {
    stored = {};
  }
  return {
    url: typeof stored.url === 'string' ? stored.url : '',
    username: typeof stored.username === 'string' ? stored.username : '',
    password: typeof stored.password === 'string' ? stored.password : '',
    category: typeof stored.category === 'string' ? stored.category : '',
    savePath: typeof stored.savePath === 'string' ? stored.savePath : '',
  };
}

function saveConfig(dataDir, config) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = configPath(dataDir);
  const next = { ...DEFAULT_CONFIG, ...config };
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch (_err) {
    // ignore chmod failures on filesystems that do not support it
  }
  return next;
}

function publicConfig(config) {
  const cfg = config || DEFAULT_CONFIG;
  return {
    configured: Boolean(cfg.url),
    url: cfg.url || '',
    username: cfg.username || '',
    hasPassword: Boolean(cfg.password),
    category: cfg.category || '',
    savePath: cfg.savePath || '',
  };
}

async function request(baseUrl, pathname, { method = 'GET', headers = {}, body } = {}) {
  const url = `${baseUrl}${pathname}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    const reason =
      (err && err.cause && (err.cause.code || err.cause.message)) ||
      (err && err.message) ||
      'network error';
    throw new Error(`Could not reach qBittorrent at ${baseUrl} (${reason})`);
  }
  return res;
}

function extractCookies(res) {
  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie')].filter(Boolean);
  return setCookies.map((c) => String(c).split(';')[0]).filter(Boolean).join('; ');
}

async function login(config) {
  const baseUrl = normalizeUrl(config.url);
  if (!baseUrl) throw new Error('qBittorrent WebUI URL is not configured');

  const body = new URLSearchParams({
    username: config.username || '',
    password: config.password || '',
  });
  const res = await request(baseUrl, '/api/v2/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: baseUrl,
      Origin: baseUrl,
    },
    body: body.toString(),
  });
  const text = (await res.text().catch(() => '')).trim();

  if (res.status === 403) {
    throw new Error('qBittorrent refused the login (HTTP 403) — check the IP ban / login attempts settings');
  }
  if (!res.ok) {
    throw new Error(`qBittorrent login failed (HTTP ${res.status})${text ? `: ${text.slice(0, 120)}` : ''}`);
  }
  if (/^fails\.?$/i.test(text)) {
    throw new Error('qBittorrent login failed — check username and password');
  }
  return { baseUrl, cookie: extractCookies(res) };
}

async function testConnection(config) {
  const baseUrl = normalizeUrl(config.url);
  if (!baseUrl) throw new Error('Enter the qBittorrent WebUI URL first');
  const { cookie } = await login({ ...config, url: baseUrl });
  const headers = { Referer: baseUrl };
  if (cookie) headers.Cookie = cookie;

  const versionRes = await request(baseUrl, '/api/v2/app/version', { headers });
  if (!versionRes.ok) {
    throw new Error(`Connected but could not read qBittorrent version (HTTP ${versionRes.status})`);
  }
  const version = (await versionRes.text()).trim();

  let webApiVersion = null;
  try {
    const apiRes = await request(baseUrl, '/api/v2/app/webapiVersion', { headers });
    if (apiRes.ok) webApiVersion = (await apiRes.text()).trim();
  } catch (_err) {
    // optional
  }
  return { ok: true, version, webApiVersion };
}

async function addMagnet(config, magnetUrl) {
  const baseUrl = normalizeUrl(config.url);
  if (!baseUrl) throw new Error('qBittorrent WebUI URL is not configured');
  if (!/^magnet:\?/i.test(String(magnetUrl || ''))) {
    throw new Error('Invalid magnet link');
  }
  const { cookie } = await login({ ...config, url: baseUrl });
  const headers = { Referer: baseUrl, Origin: baseUrl };
  if (cookie) headers.Cookie = cookie;

  const form = new FormData();
  form.append('urls', magnetUrl);
  const category = String(config.category || '').trim();
  const savePath = String(config.savePath || '').trim();
  if (category) form.append('category', category);
  if (savePath) form.append('savepath', savePath);

  const res = await request(baseUrl, '/api/v2/torrents/add', {
    method: 'POST',
    headers,
    body: form,
  });
  const text = (await res.text().catch(() => '')).trim();
  if (!res.ok) {
    throw new Error(`qBittorrent could not add the torrent (HTTP ${res.status})${text ? `: ${text.slice(0, 120)}` : ''}`);
  }
  if (/^fails\.?$/i.test(text)) {
    throw new Error('qBittorrent rejected the magnet link');
  }

  // Log out best-effort so we do not leave an unused session behind.
  request(baseUrl, '/api/v2/auth/logout', { method: 'POST', headers }).catch(() => {});

  return { ok: true };
}

module.exports = {
  loadConfig,
  saveConfig,
  publicConfig,
  normalizeUrl,
  testConnection,
  addMagnet,
};
