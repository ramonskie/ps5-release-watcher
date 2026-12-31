'use strict';

const fs = require('fs');
const path = require('path');
const { normalizeGameKey } = require('./parser');
const { parseMagnetHash } = require('./magnet');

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

function envConfig(env = process.env) {
  const value = (name, { trim = true } = {}) => {
    const raw = env && env[name];
    if (typeof raw !== 'string') return null;
    const text = trim ? raw.trim() : raw;
    return text ? text : null;
  };
  return {
    url: value('QBITTORRENT_URL'),
    username: value('QBITTORRENT_USERNAME'),
    password: value('QBITTORRENT_PASSWORD', { trim: false }),
    category: value('QBITTORRENT_CATEGORY'),
    savePath: value('QBITTORRENT_SAVE_PATH'),
  };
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
  const env = envConfig();
  const pick = (field) => {
    if (typeof stored[field] === 'string') return stored[field];
    if (typeof env[field] === 'string') return env[field];
    return '';
  };
  return {
    url: pick('url'),
    username: pick('username'),
    password: pick('password'),
    category: pick('category'),
    savePath: pick('savePath'),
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

async function listTorrents(config) {
  const baseUrl = normalizeUrl(config.url);
  if (!baseUrl) throw new Error('qBittorrent WebUI URL is not configured');
  const { cookie } = await login({ ...config, url: baseUrl });
  const headers = { Referer: baseUrl };
  if (cookie) headers.Cookie = cookie;

  const res = await request(baseUrl, '/api/v2/torrents/info', { headers });
  if (!res.ok) {
    throw new Error(`Could not read torrents from qBittorrent (HTTP ${res.status})`);
  }
  let data;
  try {
    data = await res.json();
  } catch (_err) {
    throw new Error('qBittorrent returned an invalid torrent list');
  }
  if (!Array.isArray(data)) {
    throw new Error('qBittorrent returned an unexpected torrent list');
  }

  request(baseUrl, '/api/v2/auth/logout', { method: 'POST', headers }).catch(() => {});
  return data;
}

function classifyTorrent(torrent) {
  const state = String((torrent && torrent.state) || '').toLowerCase();
  const rawProgress = Number(torrent && torrent.progress);
  const progress = Number.isFinite(rawProgress) ? Math.max(0, Math.min(1, rawProgress)) : 0;
  if (state === 'error' || state === 'missingfiles') return 'error';
  if (progress >= 0.9999) return 'finished';
  if (
    /^(uploading|pausedup|stoppedup|queuedup|stalledup|checkingup|forcedup)$/.test(state)
  ) {
    return 'finished';
  }
  if (/^(pauseddl|stoppeddl)$/.test(state)) return 'paused';
  return 'downloading';
}

function contentBaseName(contentPath) {
  const raw = String(contentPath || '').trim();
  if (!raw) return '';
  const base = path.basename(raw.replace(/[\\/]+$/, ''));
  if (!base) return '';
  return base.replace(/\.(zip|rar|7z|iso|pkg|fpkg|ffpkg|exfat|nsp|nsz)$/i, '');
}

function torrentTitleSources(torrent) {
  const out = [];
  const push = (value) => {
    const text = String(value || '').trim();
    if (text && !out.includes(text)) out.push(text);
  };
  push(torrent && torrent.name);
  const name = String((torrent && torrent.name) || '').trim();
  for (const field of ['content_path', 'root_path']) {
    const base = contentBaseName(torrent && torrent[field]);
    if (base && base !== name) push(base);
  }
  return out;
}

function summarizeTorrent(torrent, match) {
  const rawProgress = Number(torrent && torrent.progress);
  const progress = Number.isFinite(rawProgress) ? Math.max(0, Math.min(1, rawProgress)) : 0;
  const num = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };
  return {
    hash: String((torrent && torrent.hash) || '').toLowerCase(),
    name: String((torrent && torrent.name) || ''),
    contentName: contentBaseName(torrent && torrent.content_path),
    status: classifyTorrent(torrent),
    state: String((torrent && torrent.state) || ''),
    progress,
    size: num(torrent && torrent.size),
    downloaded: num(torrent && torrent.downloaded),
    dlspeed: num(torrent && torrent.dlspeed),
    eta: num(torrent && torrent.eta),
    category: String((torrent && torrent.category) || ''),
    addedOn: num(torrent && torrent.added_on) ? new Date(num(torrent.added_on) * 1000).toISOString() : null,
    completionOn:
      num(torrent && torrent.completion_on) > 0
        ? new Date(num(torrent.completion_on) * 1000).toISOString()
        : null,
    match: match || 'name',
  };
}

function summarizeTorrentGroup(items) {
  if (!items.length) return null;
  const priority = { downloading: 4, paused: 3, error: 2, finished: 1 };
  let status = items[0].status;
  for (const item of items) {
    if ((priority[item.status] || 0) > (priority[status] || 0)) status = item.status;
  }
  const active = items.filter((item) => item.status === 'downloading' || item.status === 'paused');
  const basis = active.length ? active : items;
  let totalSize = 0;
  let downloaded = 0;
  for (const item of basis) {
    const size = item.size > 0 ? item.size : 1;
    totalSize += size;
    downloaded += size * (item.status === 'finished' ? 1 : item.progress);
  }
  const progress = totalSize
    ? Math.max(0, Math.min(1, downloaded / totalSize))
    : status === 'finished'
    ? 1
    : 0;
  return {
    status,
    progress,
    count: items.length,
    downloadingCount: items.filter((item) => item.status === 'downloading').length,
    finishedCount: items.filter((item) => item.status === 'finished').length,
    torrents: items,
  };
}

function matchKey(value) {
  const folded = String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
  return normalizeGameKey(folded);
}

const PAREN_NOISE =
  /^(?:v?\d+(?:\.\d+)*(?:\s*[-–—].*)?|\d{4}|русская версия|русификатор|rus|eng|multi\d*|ps5|ps4|update.*|обновление.*|version.*|версия.*|.*fpkg.*|.*exfat.*|.*folder.*|.*pkg.*|.*iso.*)$/i;

function stripTorrentTitle(name) {
  let t = String(name || '').replace(/\s+/g, ' ').trim();
  while (/^\[[^\]]+\]\s*/.test(t)) t = t.replace(/^\[[^\]]+\]\s*/, '');
  let changed = true;
  while (changed) {
    changed = false;
    const next = t.replace(/\s*\[[^\]]*\]\s*$/, '').trim();
    if (next !== t) {
      t = next;
      changed = true;
    }
  }
  changed = true;
  while (changed) {
    changed = false;
    const m = t.match(/\s*\(([^()]*)\)\s*$/);
    if (m && PAREN_NOISE.test(m[1].trim())) {
      t = t.slice(0, m.index).trim();
      changed = true;
    }
  }
  return t || String(name || '');
}

function titleVariants(name) {
  const seen = new Set();
  const variants = [];
  for (const raw of [name, stripTorrentTitle(name)]) {
    const norm = matchKey(raw);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      variants.push(norm.split(' ').filter(Boolean));
    }
  }
  return variants;
}

function containsPhrase(haystack, needle) {
  if (!needle.length || needle.length > haystack.length) return false;
  for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    let ok = true;
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function scoreGameMatch(torrentVariants, gameTokens) {
  let best = 0;
  for (const variant of torrentVariants) {
    if (!containsPhrase(variant, gameTokens)) continue;
    const extra = Math.max(0, variant.length - gameTokens.length);
    const score = gameTokens.length * 100 - extra * 3 + (variant.length === gameTokens.length ? 60 : 0);
    if (score > best) best = score;
  }
  return best;
}

function scoreThreadMatch(thread, torrentVariants, torrentNorm) {
  const threadTitle = thread.title || thread.gameTitle || '';
  const threadVariants = titleVariants(threadTitle);
  let best = 0;
  for (const tv of threadVariants) {
    for (const rv of torrentVariants) {
      if (containsPhrase(rv, tv) || containsPhrase(tv, rv)) {
        best = Math.max(best, 140 + Math.min(tv.length, rv.length) * 2);
        continue;
      }
      const shorter = tv.length <= rv.length ? tv : rv;
      const longer = tv.length <= rv.length ? rv : tv;
      const inter = shorter.filter((token) => longer.includes(token)).length;
      const ratio = shorter.length ? inter / shorter.length : 0;
      if (ratio >= 0.7) best = Math.max(best, ratio * 90 + inter);
    }
  }
  for (const version of thread.titleVersions || []) {
    const v = String(version || '').toLowerCase();
    if (v && torrentNorm.includes(v)) best += 12;
  }
  return best;
}

function attachTorrentStatus(view, torrents, links) {
  if (!view || !Array.isArray(view.games)) return view;
  const torrentList = Array.isArray(torrents) ? torrents : [];
  const linkMap = links && typeof links === 'object' ? links : {};

  const topicToPlace = new Map();
  const knownHashThreads = new Set();
  const gameEntries = [];
  for (const game of view.games) {
    const entry = {
      game,
      key: game.key,
      nameNorm: matchKey(game.name || ''),
      tokens: matchKey(game.name || '').split(' ').filter(Boolean),
      threads: [],
      matches: new Map(),
    };
    for (const thread of game.threads || []) {
      thread.qbittorrent = null;
      entry.threads.push(thread);
      topicToPlace.set(String(thread.id), { entry, thread });
      if (String(linkMap[thread.id] || '').trim()) {
        knownHashThreads.add(String(thread.id));
      }
    }
    gameEntries.push(entry);
  }

  const hashToTopics = new Map();
  for (const [topicId, hash] of Object.entries(linkMap)) {
    const h = String(hash || '').toLowerCase();
    if (!h) continue;
    if (!hashToTopics.has(h)) hashToTopics.set(h, []);
    hashToTopics.get(h).push(String(topicId));
  }

  const threadMatches = new Map(); // threadId -> [{ torrent, match }]
  const gameOnlyMatches = new Map(); // gameKey -> [{ torrent, match }]

  const addThreadMatch = (entry, thread, torrent, match) => {
    const key = `${entry.key}\u0000${thread.id}`;
    if (!threadMatches.has(key)) threadMatches.set(key, []);
    threadMatches.get(key).push({ torrent, match });
  };
  const addGameMatch = (entry, torrent, match) => {
    if (!gameOnlyMatches.has(entry.key)) gameOnlyMatches.set(entry.key, []);
    gameOnlyMatches.get(entry.key).push({ torrent, match });
  };

  const preparedTorrents = [];
  for (const torrent of torrentList) {
    if (!torrent || !torrent.hash) continue;
    const hash = String(torrent.hash).toLowerCase();
    const variants = [];
    const seenVariants = new Set();
    for (const source of torrentTitleSources(torrent)) {
      for (const tokens of titleVariants(source)) {
        const key = tokens.join(' ');
        if (key && !seenVariants.has(key)) {
          seenVariants.add(key);
          variants.push(tokens);
        }
      }
    }
    const norm = [...seenVariants].join(' ');
    if (!variants.length) continue;
    preparedTorrents.push({ torrent, hash, variants, norm, assigned: false });

    const linkedTopics = hashToTopics.get(hash) || [];
    for (const topicId of linkedTopics) {
      const place = topicToPlace.get(topicId);
      if (!place) continue;
      addThreadMatch(place.entry, place.thread, torrent, 'hash');
      preparedTorrents[preparedTorrents.length - 1].assigned = true;
      break;
    }
  }

  for (const item of preparedTorrents) {
    if (item.assigned) continue;
    let bestEntry = null;
    let bestScore = 0;
    for (const entry of gameEntries) {
      if (!entry.tokens.length) continue;
      const score = scoreGameMatch(item.variants, entry.tokens);
      if (score > bestScore) {
        bestScore = score;
        bestEntry = entry;
      }
    }
    if (!bestEntry) continue;

    const hasKnownThreads = bestEntry.threads.some((thread) =>
      knownHashThreads.has(String(thread.id))
    );
    const unknownThreads = bestEntry.threads.filter(
      (thread) => !knownHashThreads.has(String(thread.id))
    );

    if (!unknownThreads.length) {
      // Every thread for this game has a resolved magnet hash. Only an exact
      // hash match is trustworthy; name matching could pick up an old torrent.
      continue;
    }

    let bestThread = null;
    let bestThreadScore = 0;
    for (const thread of unknownThreads) {
      const score = scoreThreadMatch(thread, item.variants, item.norm);
      if (score > bestThreadScore) {
        bestThreadScore = score;
        bestThread = thread;
      }
    }
    if (bestThread && bestThreadScore >= 55) {
      addThreadMatch(bestEntry, bestThread, item.torrent, 'title');
      continue;
    }
    if (!bestThread && bestEntry.threads.length === 1) {
      // Single-thread game with no magnet hash yet: a game-name match is
      // specific enough to attach to the thread.
      addThreadMatch(bestEntry, unknownThreads[0], item.torrent, 'title');
      continue;
    }

    let knownMatchScore = 0;
    for (const thread of bestEntry.threads) {
      if (!knownHashThreads.has(String(thread.id))) continue;
      knownMatchScore = Math.max(
        knownMatchScore,
        scoreThreadMatch(thread, item.variants, item.norm)
      );
    }
    // This looks like a different/older torrent for a thread whose current
    // magnet hash we already know.
    if (knownMatchScore >= 55) continue;
    // If the game has any hash-resolved threads, do not fall back to a vague
    // game-name-only match for unassigned torrents.
    if (hasKnownThreads) continue;
    addGameMatch(bestEntry, item.torrent, 'title');
  }

  for (const entry of gameEntries) {
    const gameItems = new Map();
    for (const thread of entry.threads) {
      const key = `${entry.key}\u0000${thread.id}`;
      const list = threadMatches.get(key) || [];
      if (!list.length) continue;
      const items = list.map(({ torrent, match }) => summarizeTorrent(torrent, match));
      thread.qbittorrent = summarizeTorrentGroup(items);
      for (const item of items) gameItems.set(item.hash || item.name, item);
    }
    for (const { torrent, match } of gameOnlyMatches.get(entry.key) || []) {
      const item = summarizeTorrent(torrent, match);
      gameItems.set(item.hash || item.name, item);
    }
    entry.game.qbittorrent = summarizeTorrentGroup([...gameItems.values()]);
  }

  return view;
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
  if (savePath) {
    form.append('savepath', savePath);
    form.append('autoTMM', 'false');
  } else if (category) {
    // Without autoTMM, qBittorrent ignores the category save path and falls
    // back to the default save path when no explicit savepath is given.
    form.append('autoTMM', 'true');
  }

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

  return { ok: true, hash: parseMagnetHash(magnetUrl) };
}

module.exports = {
  loadConfig,
  saveConfig,
  publicConfig,
  normalizeUrl,
  testConnection,
  listTorrents,
  classifyTorrent,
  parseMagnetHash,
  attachTorrentStatus,
  addMagnet,
};
