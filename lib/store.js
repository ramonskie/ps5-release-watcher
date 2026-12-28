'use strict';

const fs = require('fs');
const path = require('path');
const { gameNameFromTitle, normalizeGameKey, extractVariant, extractFormats } = require('./parser');

const DEFAULT_TOPIC_ID = '6950760';
const DEFAULT_REPO = 'rimidalv333/longshot-oberon';
const STATE_VERSION = 2;

function nowIso() {
  return new Date().toISOString();
}

function freshState() {
  const now = nowIso();
  return {
    version: STATE_VERSION,
    createdAt: now,
    defaultsInitialized: false,
    gamesInitialized: false,
    config: {
      configVersion: 2,
      intervalMinutes: 1440,
      myFirmware: '',
      notifications: true,
      autoWatch: true,
      categoryEnabled: true,
      categoryId: 546,
    },
    meta: {
      lastScanAt: null,
      lastScanDurationMs: null,
      scanning: false,
      scanStartedAt: null,
      lastError: null,
      nextScanAt: null,
    },
    topics: {},
    followedGames: {},
    qbtLinks: {},
    qbtMagnetMisses: {},
    category: {
      baselineDone: false,
      lastScanAt: null,
      topics: {},
    },
    events: [],
    upstream: {
      repo: null,
      lastTag: null,
      latestName: null,
      publishedAt: null,
      url: null,
      releases: [],
      lastCheckedAt: null,
    },
    repos: [{ repo: DEFAULT_REPO, topicId: DEFAULT_TOPIC_ID }],
  };
}

function mergeDefaults(target, defaults) {
  for (const key of Object.keys(defaults)) {
    if (target[key] === undefined) {
      target[key] = defaults[key];
    } else if (
      defaults[key] &&
      typeof defaults[key] === 'object' &&
      !Array.isArray(defaults[key]) &&
      target[key] &&
      typeof target[key] === 'object' &&
      !Array.isArray(target[key])
    ) {
      mergeDefaults(target[key], defaults[key]);
    }
  }
  return target;
}

function statePath(dataDir) {
  return path.join(dataDir, 'state.json');
}

function loadState(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'images'), { recursive: true });
  let state = freshState();
  let dirty = false;
  const file = statePath(dataDir);
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && parsed.version === STATE_VERSION) {
        // Snapshot the stored config before mergeDefaults fills in defaults.
        const oldConfig = { ...(parsed.config || {}) };
        state = mergeDefaults(parsed, freshState());
        if (!(Number(oldConfig.configVersion) >= 2)) {
          // v0.1 scanned every 30 min by default. Move untouched installs to
          // once a day, but preserve an interval the user explicitly changed.
          if (oldConfig.intervalMinutes === undefined || oldConfig.intervalMinutes === 30) {
            state.config.intervalMinutes = 1440;
          }
          state.config.configVersion = 2;
          dirty = true;
        }
      } else {
        console.log(`[store] State schema changed; starting with a fresh baseline.`);
      }
    } catch (err) {
      console.error(`[store] Could not parse state.json, starting fresh: ${err.message}`);
      state = freshState();
    }
  }
  if (!state.defaultsInitialized) {
    addTopic(state, DEFAULT_TOPIC_ID, { auto: false });
    state.defaultsInitialized = true;
    dirty = true;
  }
  if (dirty) saveState(dataDir, state);
  return state;
}

function saveState(dataDir, state) {
  const file = statePath(dataDir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

function topicUrl(id) {
  return `https://rutracker.org/forum/viewtopic.php?t=${id}`;
}

function addTopic(state, id, { auto = false, gameKey = null } = {}) {
  const sid = String(id);
  if (state.topics[sid]) {
    if (gameKey && !state.topics[sid].gameKey) state.topics[sid].gameKey = gameKey;
    return state.topics[sid];
  }
  const now = nowIso();
  state.topics[sid] = {
    id: sid,
    url: topicUrl(sid),
    addedAt: now,
    auto,
    gameKey: gameKey || null,
    current: null,
    imageUrls: [],
    images: [],
    history: [],
    lastCheckedAt: null,
    lastError: null,
    firmwareReports: [],
    firmwareInitialized: false,
    firmwareScannedPages: 0,
    firmwareLastScanAt: null,
  };
  return state.topics[sid];
}

function addEvent(state, event) {
  const now = nowIso();
  const gameTitle = event.gameTitle || gameNameFromTitle(event.title || '');
  const full = {
    id: `ev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    at: now,
    seen: false,
    ...event,
    gameTitle,
    gameKey: event.gameKey || normalizeGameKey(gameTitle),
  };
  state.events.unshift(full);
  if (state.events.length > 250) state.events.length = 250;
  return full;
}

function parseVersionParts(value) {
  if (!value) return null;
  const m = String(value).match(/(\d+(?:\.\d+)*)/);
  if (!m) return null;
  return m[1].split('.').map((n) => parseInt(n, 10));
}

function compareVersion(a, b) {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  if (!pa || !pb) return 0;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function buildThreadView(state, categoryTopic, gameKey, watchedOverride) {
  const id = categoryTopic ? categoryTopic.id : watchedOverride.id;
  const watched = state.topics[id];
  const cur = watched && watched.current ? watched.current : null;
  const topicEvents = state.events.filter((e) => String(e.topicId) === String(id));
  const unseen = topicEvents.filter((e) => !e.seen);
  const title = cur ? cur.title : categoryTopic ? categoryTopic.title : null;
  const gameTitle = cur
    ? cur.gameTitle
    : categoryTopic
    ? categoryTopic.gameTitle
    : gameNameFromTitle(title || '');
  const variant = categoryTopic
    ? categoryTopic.variant
    : extractVariant(title || '', gameTitle || '');
  const formats =
    (cur && Array.isArray(cur.formats) && cur.formats.length && cur.formats) ||
    (categoryTopic && Array.isArray(categoryTopic.formats) && categoryTopic.formats.length
      ? categoryTopic.formats
      : null) ||
    extractFormats(title || '', variant || '');
  return {
    id: String(id),
    url: topicUrl(id),
    title,
    gameTitle,
    gameKey,
    variant,
    formats,
    titleVersions:
      (cur && cur.versions && cur.versions.titleVersions) ||
      (categoryTopic && categoryTopic.titleVersions) ||
      [],
    lastPostAt: categoryTopic ? categoryTopic.lastPostAt : null,
    replies: categoryTopic ? categoryTopic.replies || 0 : null,
    pages: categoryTopic ? categoryTopic.pages || 1 : null,
    firstSeenAt: categoryTopic ? categoryTopic.firstSeenAt : watched ? watched.addedAt : null,
    tracked: Boolean(watched),
    pending: Boolean(watched && !cur),
    images: watched && watched.images ? watched.images : [],
    editStamp: cur ? cur.editStamp : null,
    updateEditStamp: cur ? cur.updateEditStamp : null,
    versions: cur ? cur.versions : null,
    displayVersion: cur
      ? cur.displayVersion
      : categoryTopic && categoryTopic.titleVersions && categoryTopic.titleVersions.length
      ? categoryTopic.titleVersions[0]
      : null,
    latestUpdate: cur ? cur.latestUpdate : null,
    updateEntries: cur ? (cur.updateEntries || []).slice(0, 3) : [],
    lastCheckedAt: watched ? watched.lastCheckedAt : null,
    lastError: watched ? watched.lastError : null,
    history: watched ? (watched.history || []).slice(0, 8) : [],
    firmwareReports: watched
      ? (watched.firmwareReports || [])
          .slice()
          .sort((a, b) => Number(b.postId) - Number(a.postId))
      : [],
    firmwareLastScanAt: watched ? watched.firmwareLastScanAt || null : null,
    torrentHash: state.qbtLinks && state.qbtLinks[id] ? state.qbtLinks[id] : null,
    torrentPreviousHash: watched ? watched.torrentPreviousHash || null : null,
    torrentUpdatedAt: watched ? watched.torrentUpdatedAt || null : null,
    unseenCount: unseen.length,
    latestUnseen: unseen[0] || null,
    hasNewThreadUnseen: unseen.some((e) => e.type === 'new-topic'),
  };
}

function buildGameCatalog(state) {
  const groups = new Map();
  const ensureGroup = (key, name) => {
    if (!groups.has(key)) {
      const followedInfo = state.followedGames && state.followedGames[key];
      groups.set(key, {
        key,
        name,
        followed: Boolean(followedInfo),
        followedAt: followedInfo ? followedInfo.followedAt : null,
        threads: [],
      });
    } else if (name && (!groups.get(key).name || groups.get(key).name.length < name.length)) {
      groups.get(key).name = name;
    }
    return groups.get(key);
  };

  const categoryTopics = state.category.topics || {};
  for (const ct of Object.values(categoryTopics)) {
    if (ct.active === false) continue;
    const gameTitle = ct.gameTitle || gameNameFromTitle(ct.title);
    const key = ct.gameKey || normalizeGameKey(gameTitle);
    const group = ensureGroup(key, gameTitle);
    group.threads.push(buildThreadView(state, ct, key));
  }

  // Watched topics that are not in the active category snapshot still appear.
  for (const wt of Object.values(state.topics || {})) {
    const ct = categoryTopics[wt.id];
    if (ct && ct.active !== false) continue;
    const cur = wt.current;
    const gameTitle = cur ? cur.gameTitle : 'Untracked release';
    const key =
      (cur && cur.gameKey) || wt.gameKey || normalizeGameKey(gameTitle) || `topic-${wt.id}`;
    const group = ensureGroup(key, gameTitle);
    group.threads.push(buildThreadView(state, null, key, wt));
  }

  const games = [];
  for (const game of groups.values()) {
    game.threads.sort((a, b) => {
      if (a.hasNewThreadUnseen !== b.hasNewThreadUnseen) return a.hasNewThreadUnseen ? -1 : 1;
      if (b.unseenCount !== a.unseenCount) return b.unseenCount - a.unseenCount;
      if (a.tracked !== b.tracked) return a.tracked ? -1 : 1;
      return String(b.lastPostAt || '').localeCompare(String(a.lastPostAt || ''));
    });
    game.threadCount = game.threads.length;
    game.trackedCount = game.threads.filter((t) => t.tracked).length;
    game.unseenCount = game.threads.reduce((sum, t) => sum + t.unseenCount, 0);
    game.titleVersions = [...new Set(game.threads.flatMap((t) => t.titleVersions || []))];
    const formatCounts = {};
    for (const thread of game.threads) {
      for (const formatName of thread.formats || []) {
        formatCounts[formatName] = (formatCounts[formatName] || 0) + 1;
      }
    }
    game.formats = Object.entries(formatCounts)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const latestUnseenEvents = game.threads
      .map((t) => t.latestUnseen)
      .filter(Boolean)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    game.latestUnseen = latestUnseenEvents[0] || null;
    game.coverImage =
      (game.threads.find((t) => t.images && t.images.length) || {}).images?.[0]?.path || null;
    games.push(game);
  }

  games.sort((a, b) => {
    if (a.followed !== b.followed) return a.followed ? -1 : 1;
    if (b.unseenCount !== a.unseenCount) return b.unseenCount - a.unseenCount;
    return String(a.name).localeCompare(String(b.name));
  });
  return games;
}

function buildView(state) {
  const now = Date.now();
  const config = state.config;
  const nextScanAt =
    state.meta.scanning || !state.meta.lastScanAt
      ? null
      : new Date(Date.parse(state.meta.lastScanAt) + config.intervalMinutes * 60000).toISOString();

  const events = state.events.slice(0, 120).map((e) => ({
    ...e,
    url: e.url || (e.topicId ? topicUrl(e.topicId) : null),
  }));
  const games = buildGameCatalog(state);
  const activeThreadCount = games.reduce((sum, g) => sum + g.threadCount, 0);

  return {
    now,
    config,
    meta: {
      ...state.meta,
      nextScanAt,
    },
    games,
    events,
    category: {
      id: config.categoryId,
      enabled: config.categoryEnabled,
      baselineDone: Boolean(state.category.baselineDone),
      lastScanAt: state.category.lastScanAt,
      totalTopics: Object.keys(state.category.topics || {}).length,
      totalGames: games.length,
      unseen: state.events.filter((e) => e.source === 'category' && !e.seen).length,
    },
    upstream: state.upstream || null,
    stats: {
      watched: Object.keys(state.topics || {}).length,
      games: games.length,
      threads: activeThreadCount,
      followedGames: Object.values(state.followedGames || {}).length,
      unseen: state.events.filter((e) => !e.seen).length,
      categoryUnseen: state.events.filter((e) => e.source === 'category' && !e.seen).length,
    },
  };
}

module.exports = {
  DEFAULT_TOPIC_ID,
  DEFAULT_REPO,
  STATE_VERSION,
  nowIso,
  freshState,
  loadState,
  saveState,
  addTopic,
  addEvent,
  compareVersion,
  topicUrl,
  buildView,
  buildGameCatalog,
};
