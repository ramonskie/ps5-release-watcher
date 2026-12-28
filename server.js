#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadState, saveState, buildView, addTopic, topicUrl } = require('./lib/store');
const { normalizeGameKey, normalizeFirmwareVersion } = require('./lib/parser');
const { scanAll, fetchTopicMagnet, fetchTopicsMagnets } = require('./lib/scraper');
const { notifyDesktop } = require('./lib/notify');
const qbt = require('./lib/qbittorrent');

const PORT = parseInt(process.env.PORT || '8788', 10);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const IMAGES_DIR = path.join(DATA_DIR, 'images');

let state = loadState(DATA_DIR);
let scanPromise = null;
let queuedRescan = false;
let qbtConfig = qbt.loadConfig(DATA_DIR);
const magnetCache = new Map();
const QBT_SNAPSHOT_TTL_MS = 15000;
let qbtSnapshot = { at: null, torrents: [], error: null };
let qbtRefreshPromise = null;
let qbtLastAttemptAt = 0;
const MAGNET_MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAGNET_RESOLVE_COOLDOWN_MS = 5 * 60 * 1000;
let magnetResolvePromise = null;
let magnetResolveLastRunAt = 0;

function resetQbtSnapshot() {
  qbtSnapshot = { at: null, torrents: [], error: null };
  qbtLastAttemptAt = 0;
  return qbtSnapshot;
}

function refreshQbtSnapshot({ force = false } = {}) {
  if (!qbtConfig.url) return Promise.resolve(resetQbtSnapshot());
  const now = Date.now();
  if (!force && qbtLastAttemptAt && now - qbtLastAttemptAt < QBT_SNAPSHOT_TTL_MS) {
    return Promise.resolve(qbtSnapshot);
  }
  if (qbtRefreshPromise) return qbtRefreshPromise;
  qbtLastAttemptAt = now;
  const config = { ...qbtConfig };
  qbtRefreshPromise = (async () => {
    try {
      const torrents = await qbt.listTorrents(config);
      if (qbtConfig.url === config.url) {
        qbtSnapshot = { at: new Date().toISOString(), torrents, error: null };
      }
    } catch (err) {
      if (qbtConfig.url === config.url) {
        qbtSnapshot = {
          at: new Date().toISOString(),
          torrents: qbtSnapshot.torrents || [],
          error: err.message || String(err),
        };
      }
    } finally {
      qbtRefreshPromise = null;
    }
    return qbtSnapshot;
  })();
  return qbtRefreshPromise;
}

function watchedTopicIds() {
  const ids = new Set(Object.keys(state.topics || {}));
  for (const [id, ct] of Object.entries((state.category && state.category.topics) || {})) {
    if (!ct || ct.active === false) continue;
    const key = ct.gameKey || normalizeGameKey(ct.gameTitle || '');
    if (key && state.followedGames && state.followedGames[key]) ids.add(String(id));
  }
  return [...ids].filter((id) => /^\d{5,12}$/.test(id));
}

function resolveWatchedMagnets({ force = false } = {}) {
  if (!qbtConfig.url) return Promise.resolve();
  if (magnetResolvePromise) return magnetResolvePromise;
  const now = Date.now();
  if (!force && magnetResolveLastRunAt && now - magnetResolveLastRunAt < MAGNET_RESOLVE_COOLDOWN_MS) {
    return Promise.resolve();
  }
  const links = state.qbtLinks || {};
  const misses = state.qbtMagnetMisses || {};
  const ids = watchedTopicIds().filter((id) => {
    if (links[id]) return false;
    if (!force && misses[id]) {
      const checkedAt = Date.parse(misses[id]);
      if (Number.isFinite(checkedAt) && now - checkedAt < MAGNET_MISS_TTL_MS) return false;
    }
    return true;
  });
  if (!ids.length) return Promise.resolve();
  magnetResolveLastRunAt = now;
  magnetResolvePromise = (async () => {
    const log = (msg) => console.log(`[qbt-magnet] ${msg}`);
    try {
      log(`resolving magnet hashes for ${ids.length} watched thread(s)…`);
      const results = await fetchTopicsMagnets(DATA_DIR, ids);
      state.qbtLinks = state.qbtLinks || {};
      state.qbtMagnetMisses = state.qbtMagnetMisses || {};
      let dirty = false;
      let found = 0;
      for (const id of ids) {
        const entry = results && results[id];
        if (!entry || entry.error) {
          log(`could not check ${id}: ${(entry && entry.error) || 'no response'}`);
          continue;
        }
        const hash = entry.magnet ? qbt.parseMagnetHash(entry.magnet) : null;
        if (hash) {
          if (state.qbtLinks[id] !== hash) dirty = true;
          state.qbtLinks[id] = hash;
          if (state.qbtMagnetMisses[id] !== undefined) {
            delete state.qbtMagnetMisses[id];
            dirty = true;
          }
          found += 1;
        } else {
          if (!state.qbtMagnetMisses[id]) dirty = true;
          state.qbtMagnetMisses[id] = new Date().toISOString();
        }
      }
      if (dirty) saveState(DATA_DIR, state);
      log(`checked ${ids.length} thread(s), cached ${found} magnet hash(es)`);
      if (found) await refreshQbtSnapshot({ force: true });
    } catch (err) {
      log(`failed: ${err.message || err}`);
    } finally {
      magnetResolvePromise = null;
    }
  })();
  return magnetResolvePromise;
}

function buildViewWithQbt() {
  const view = buildView(state);
  const qb = qbt.publicConfig(qbtConfig);
  view.qbittorrent = {
    ...qb,
    statusCheckedAt: qbtSnapshot.at,
    statusError: qbtSnapshot.error,
    torrentCount: qbtSnapshot.torrents.length,
  };
  if (qb.configured) {
    qbt.attachTorrentStatus(view, qbtSnapshot.torrents, state.qbtLinks || {});
  }
  return view;
}

function startScan(reason) {
  if (scanPromise) {
    if (reason === 'manual') queuedRescan = true;
    return scanPromise;
  }
  scanPromise = (async () => {
    try {
      const notify = (event) => {
        if (state.config.notifications) notifyDesktop(event);
      };
      const result = await scanAll(state, DATA_DIR, {
        notify,
        log: (msg) => console.log(`[scan:${reason}] ${msg}`),
      });
      console.log(
        `[scan:${reason}] finished in ${result.durationMs}ms with ${result.events.length} new event(s)`
      );
      magnetCache.clear();
      if (qbtConfig.url) {
        refreshQbtSnapshot({ force: true }).catch(() => {});
        resolveWatchedMagnets().catch(() => {});
      }
      return result;
    } catch (err) {
      state.meta.scanning = false;
      state.meta.lastError = err.message || String(err);
      try {
        saveState(DATA_DIR, state);
      } catch (_err) {
        // ignore
      }
      console.error(`[scan:${reason}] fatal: ${err.stack || err}`);
      return { events: [], durationMs: 0 };
    } finally {
      scanPromise = null;
      if (queuedRescan) {
        queuedRescan = false;
        setImmediate(() => startScan('queued'));
      }
    }
  })();
  return scanPromise;
}

function scheduleTick() {
  if (qbtConfig.url) {
    if (!qbtRefreshPromise) {
      const age = qbtLastAttemptAt ? Date.now() - qbtLastAttemptAt : Infinity;
      if (age >= QBT_SNAPSHOT_TTL_MS) refreshQbtSnapshot().catch(() => {});
    }
    if (!magnetResolvePromise && !scanPromise) resolveWatchedMagnets().catch(() => {});
  }
  if (scanPromise) return;
  const last = state.meta.lastScanAt ? Date.parse(state.meta.lastScanAt) : 0;
  const intervalMs = Math.max(1, state.config.intervalMinutes || 1440) * 60000;
  if (!last || Date.now() >= last + intervalMs) {
    startScan('schedule');
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendFile(res, filePath, { cache = 'no-store' } = {}) {
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': cache,
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

async function handleApi(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/state') {
    if (qbtConfig.url) refreshQbtSnapshot().catch(() => {});
    return sendJson(res, 200, buildViewWithQbt());
  }

  if (req.method === 'GET' && pathname === '/api/qbittorrent/status') {
    await refreshQbtSnapshot({ force: true });
    return sendJson(res, 200, {
      checkedAt: qbtSnapshot.at,
      error: qbtSnapshot.error,
      torrentCount: qbtSnapshot.torrents.length,
      view: buildViewWithQbt(),
    });
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }

  if (pathname === '/api/refresh') {
    if (scanPromise) queuedRescan = true;
    else startScan('manual');
    return sendJson(res, 200, { started: true, view: buildViewWithQbt() });
  }

  if (pathname === '/api/watch') {
    const raw = String(body.url || body.id || '').trim();
    const m = raw.match(/(?:[?&]t=|^)(\d{5,12})\b/) || raw.match(/\b(\d{5,12})\b/);
    if (!m) return sendJson(res, 400, { error: 'Enter a rutracker topic URL or topic ID' });
    const id = m[1];
    if (!state.topics[id]) {
      const topic = addTopic(state, id, { auto: false });
      topic.history.unshift({
        at: new Date().toISOString(),
        type: 'added',
        summary: 'Added to watchlist',
      });
      saveState(DATA_DIR, state);
      if (qbtConfig.url) resolveWatchedMagnets().catch(() => {});
      if (scanPromise) queuedRescan = true;
      else startScan('watch');
    }
    return sendJson(res, 200, { added: id, view: buildViewWithQbt() });
  }

  if (pathname === '/api/follow') {
    const key = String(body.key || '').trim();
    if (!key) return sendJson(res, 400, { error: 'Missing game key' });
    const gameTopics = Object.values(state.category.topics || {}).filter(
      (t) => t.active !== false && (t.gameKey || normalizeGameKey(t.gameTitle)) === key
    );
    if (!gameTopics.length) return sendJson(res, 404, { error: 'Game not found in the PS5 index' });
    const name = body.name || gameTopics[0].gameTitle || key;
    const now = new Date().toISOString();
    state.followedGames = state.followedGames || {};
    if (!state.followedGames[key]) {
      state.followedGames[key] = { key, name, followedAt: now };
    }
    for (const t of gameTopics) {
      const topic = addTopic(state, t.id, { auto: true, gameKey: key });
      if (!topic.history.some((h) => h.summary === 'Auto-watched (followed game)')) {
        topic.history.unshift({
          at: now,
          type: 'added',
          summary: 'Auto-watched (followed game)',
        });
      }
    }
    saveState(DATA_DIR, state);
    if (qbtConfig.url) resolveWatchedMagnets().catch(() => {});
    if (scanPromise) queuedRescan = true;
    else startScan('follow');
    return sendJson(res, 200, { followed: key, view: buildViewWithQbt() });
  }

  if (pathname === '/api/unfollow') {
    const key = String(body.key || '').trim();
    if (!key) return sendJson(res, 400, { error: 'Missing game key' });
    if (state.followedGames) delete state.followedGames[key];
    for (const [id, topic] of Object.entries(state.topics)) {
      const ct = state.category.topics[id];
      const topicKey =
        (topic.current && topic.current.gameKey) ||
        topic.gameKey ||
        (ct && (ct.gameKey || normalizeGameKey(ct.gameTitle)));
      if (topicKey === key || (ct && (ct.gameKey || normalizeGameKey(ct.gameTitle)) === key)) {
        delete state.topics[id];
      }
    }
    saveState(DATA_DIR, state);
    return sendJson(res, 200, { unfollowed: key, view: buildViewWithQbt() });
  }

  if (pathname === '/api/unwatch') {
    const id = String(body.id || '').trim();
    if (!id || !state.topics[id]) return sendJson(res, 404, { error: 'Topic is not watched' });
    delete state.topics[id];
    saveState(DATA_DIR, state);
    return sendJson(res, 200, { removed: id, view: buildViewWithQbt() });
  }

  if (pathname === '/api/seen') {
    if (body.all) {
      for (const event of state.events) event.seen = true;
    } else if (body.gameKey) {
      for (const event of state.events) {
        if (String(event.gameKey) === String(body.gameKey)) event.seen = true;
      }
    } else if (body.topicId) {
      for (const event of state.events) {
        if (String(event.topicId) === String(body.topicId)) event.seen = true;
      }
    } else if (body.id) {
      const event = state.events.find((e) => e.id === body.id);
      if (event) event.seen = true;
    }
    saveState(DATA_DIR, state);
    return sendJson(res, 200, { view: buildViewWithQbt() });
  }

  if (pathname === '/api/config') {
    const next = {};
    if (body.intervalMinutes !== undefined) {
      const n = Number(body.intervalMinutes);
      if (!Number.isFinite(n) || n < 5 || n > 10080) {
        return sendJson(res, 400, { error: 'Interval must be between 5 and 10080 minutes (up to 7 days)' });
      }
      next.intervalMinutes = Math.round(n);
    }
    if (body.myFirmware !== undefined) {
      const raw = String(body.myFirmware || '').trim();
      if (!raw) {
        next.myFirmware = '';
      } else {
        const normalized = normalizeFirmwareVersion(raw);
        if (!normalized) {
          return sendJson(res, 400, {
            error: 'Firmware must look like 13.60, 4.03 or 9.xx',
          });
        }
        next.myFirmware = normalized;
      }
    }
    for (const key of ['notifications', 'autoWatch', 'categoryEnabled']) {
      if (body[key] !== undefined) next[key] = Boolean(body[key]);
    }
    Object.assign(state.config, next);
    if (next.intervalMinutes && state.meta.lastScanAt && !state.meta.scanning) {
      state.meta.nextScanAt = new Date(
        Date.parse(state.meta.lastScanAt) + state.config.intervalMinutes * 60000
      ).toISOString();
    }
    saveState(DATA_DIR, state);
    return sendJson(res, 200, { view: buildViewWithQbt() });
  }

  if (pathname === '/api/qbittorrent/config') {
    const next = { ...qbtConfig };
    if (body.url !== undefined) {
      try {
        next.url = qbt.normalizeUrl(body.url);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    if (body.username !== undefined) next.username = String(body.username || '').trim();
    if (typeof body.password === 'string' && body.password.length > 0) {
      next.password = body.password;
    }
    if (body.clearPassword) next.password = '';
    if (body.category !== undefined) next.category = String(body.category || '').trim();
    if (body.savePath !== undefined) next.savePath = String(body.savePath || '').trim();
    qbtConfig = qbt.saveConfig(DATA_DIR, next);
    if (!qbtConfig.url) resetQbtSnapshot();
    else {
      refreshQbtSnapshot({ force: true }).catch(() => {});
      resolveWatchedMagnets().catch(() => {});
    }
    return sendJson(res, 200, {
      config: qbt.publicConfig(qbtConfig),
      view: buildViewWithQbt(),
    });
  }

  if (pathname === '/api/qbittorrent/test') {
    const candidate = { ...qbtConfig };
    if (body.url !== undefined) {
      try {
        candidate.url = qbt.normalizeUrl(body.url);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    if (body.username !== undefined) candidate.username = String(body.username || '').trim();
    if (typeof body.password === 'string' && body.password.length > 0) {
      candidate.password = body.password;
    }
    if (body.category !== undefined) candidate.category = String(body.category || '').trim();
    if (body.savePath !== undefined) candidate.savePath = String(body.savePath || '').trim();
    try {
      const info = await qbt.testConnection(candidate);
      return sendJson(res, 200, info);
    } catch (err) {
      return sendJson(res, 502, { error: err.message || String(err) });
    }
  }

  if (pathname === '/api/qbittorrent/add') {
    const topicId = String(body.topicId || '').trim();
    if (!/^\d{5,12}$/.test(topicId)) {
      return sendJson(res, 400, { error: 'Invalid rutracker topic ID' });
    }
    if (!qbtConfig.url) {
      return sendJson(res, 400, {
        error: 'qBittorrent is not configured yet — open qBittorrent settings first.',
      });
    }
    const known =
      (state.category.topics && state.category.topics[topicId]) || state.topics[topicId];
    if (!known) {
      return sendJson(res, 404, { error: 'Thread not found in the PS5 index' });
    }
    let magnet = magnetCache.get(topicId) || null;
    const currentHash = state.qbtLinks && state.qbtLinks[topicId];
    if (magnet && currentHash) {
      const cachedHash = qbt.parseMagnetHash(magnet);
      if (cachedHash && cachedHash !== currentHash) magnet = null;
    }
    try {
      if (!magnet) {
        magnet = await fetchTopicMagnet(DATA_DIR, topicId);
        if (!magnet) {
          return sendJson(res, 422, {
            error:
              'No magnet link found for this thread — RuTracker has no torrent attached to it (common for Homebrew/fpkg releases).',
          });
        }
        magnetCache.set(topicId, magnet);
      }
      const added = await qbt.addMagnet(qbtConfig, magnet);
      if (added && added.hash) {
        state.qbtLinks = state.qbtLinks || {};
        state.qbtLinks[topicId] = added.hash;
        const topic = state.topics && state.topics[topicId];
        if (topic && topic.torrentUpdatedAt) {
          delete topic.torrentUpdatedAt;
          delete topic.torrentPreviousHash;
        }
        saveState(DATA_DIR, state);
      }
      await refreshQbtSnapshot({ force: true });
    } catch (err) {
      return sendJson(res, 502, { error: err.message || String(err) });
    }
    return sendJson(res, 200, {
      ok: true,
      topicId,
      message: 'Magnet link added to qBittorrent',
      view: buildViewWithQbt(),
    });
  }

  return sendJson(res, 404, { error: 'Unknown API route' });
}

function createServer() {
  return http.createServer((req, res) => {
    let parsed;
    try {
      parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch (_err) {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }
    const pathname = decodeURIComponent(parsed.pathname);

    if (pathname.startsWith('/api/')) {
      handleApi(req, res, pathname).catch((err) => {
        console.error(`[api] ${err.stack || err}`);
        if (!res.headersSent) sendJson(res, 500, { error: err.message });
      });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end('Method not allowed');
      return;
    }

    if (pathname.startsWith('/images/')) {
      const name = path.basename(pathname);
      if (!/^[a-f0-9]{20}\.(jpg|png|webp|gif|avif)$/i.test(name)) {
        res.writeHead(400);
        res.end('Bad image name');
        return;
      }
      sendFile(res, path.join(IMAGES_DIR, name), { cache: 'public, max-age=86400' });
      return;
    }

    let filePath;
    if (pathname === '/') filePath = path.join(PUBLIC_DIR, 'index.html');
    else {
      const relative = pathname.replace(/^\/+/, '');
      filePath = path.resolve(PUBLIC_DIR, relative);
      if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
    }
    sendFile(res, filePath, { cache: 'no-store' });
  });
}

async function main() {
  if (process.argv.includes('--scan-once')) {
    state = loadState(DATA_DIR);
    const notify = (event) => {
      if (state.config.notifications) notifyDesktop(event);
    };
    const result = await scanAll(state, DATA_DIR, {
      notify,
      log: (msg) => console.log(msg),
    });
    console.log(`Scan finished in ${result.durationMs}ms, ${result.events.length} new event(s).`);
    console.log(`State: ${path.join(DATA_DIR, 'state.json')}`);
    return;
  }

  const server = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`PS5 Release Watcher listening on http://${HOST}:${PORT}`);
    console.log(`Data directory: ${DATA_DIR}`);
  });
  setTimeout(scheduleTick, 1000);
  setInterval(scheduleTick, 15000);
}

if (require.main === module) {
  process.on('unhandledRejection', (err) => {
    console.error(`[server] unhandled rejection: ${err && err.stack ? err.stack : err}`);
  });
  main().catch((err) => {
    console.error(err.stack || err);
    process.exit(1);
  });
}

module.exports = { createServer };
