'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');
const { chromium } = require('playwright');
const parser = require('./parser');
const store = require('./store');
const translate = require('./translate');
const { parseMagnetHash } = require('./magnet');

const RUTRACKER_BASE = 'https://rutracker.org/forum';
const MAX_IMAGES_PER_TOPIC = 3;

// Scans and manual magnet lookups share the same Chromium profile, so they
// must never run concurrently.
let browserQueue = Promise.resolve();
function withBrowserLock(task) {
  const run = browserQueue.then(task, task);
  browserQueue = run.then(
    () => {},
    () => {}
  );
  return run;
}

function findBrave() {
  const candidates = [
    process.env.BRAVE_PATH,
    '/opt/brave.com/brave/brave',
    '/usr/bin/brave-browser',
    '/usr/bin/brave',
  ];
  try {
    // In the Docker image (and on machines with Playwright browsers installed)
    // the bundled Chromium is the available browser.
    const bundled = chromium.executablePath();
    if (bundled) candidates.push(bundled);
  } catch (_err) {
    // ignore missing browser registry
  }
  candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser');
  return candidates.filter(Boolean).find((p) => fs.existsSync(p)) || null;
}

let cachedUa = null;
function browserUserAgent() {
  if (cachedUa) return cachedUa;
  let major = '159';
  try {
    const exe = findBrave();
    if (exe) {
      const out = execSync(`"${exe}" --version`, { timeout: 5000, encoding: 'utf8' });
      const m = out.match(/\b(\d+)\./);
      if (m) major = m[1];
    }
  } catch (_err) {
    // fall back to a recent desktop Chrome UA
  }
  cachedUa = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
  return cachedUa;
}

async function launchContext(dataDir) {
  const profileDir = path.join(dataDir, 'browser-profile');
  fs.mkdirSync(profileDir, { recursive: true });
  const opts = {
    headless: true,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--disable-dev-shm-usage'],
    locale: 'ru-RU',
    userAgent: browserUserAgent(),
    viewport: { width: 1280, height: 900 },
  };
  const exe = findBrave();
  if (exe) opts.executablePath = exe;
  return chromium.launchPersistentContext(profileDir, opts);
}

async function preparePage(ctx) {
  const page = ctx.pages()[0] || (await ctx.newPage());
  page.setDefaultTimeout(60000);
  await page.goto(`${RUTRACKER_BASE}/viewforum.php?f=546`, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  // Cloudflare may show an interstitial briefly even while serving the page.
  await page
    .waitForFunction(
      () => {
        const text = (document.body && document.body.innerText) || '';
        return /RuTracker|Игры|PS5|ТЕМЫ/i.test(text) && !/Выполнение проверки безопасности|Just a moment/i.test(text);
      },
      { timeout: 20000 }
    )
    .catch(() => {});
  await page.waitForTimeout(1500);
  return page;
}

async function fetchHtmlBatch(page, urls, concurrency = 4) {
  if (!urls.length) return {};
  return page.evaluate(
    async ({ urls: list, concurrency: limit }) => {
      const out = {};
      let next = 0;
      async function worker() {
        while (next < list.length) {
          const url = list[next];
          next += 1;
          try {
            const res = await fetch(url, { credentials: 'include' });
            const buf = await res.arrayBuffer();
            const contentType = res.headers.get('content-type') || '';
            // RuTracker serves windows-1251 HTML; fetch().text() would assume UTF-8.
            const encoding = /charset=utf-8/i.test(contentType)
              ? 'utf-8'
              : 'windows-1251';
            const text = new TextDecoder(encoding).decode(buf);
            out[url] = { status: res.status, text };
          } catch (err) {
            out[url] = { error: String(err && err.message ? err.message : err) };
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
      return out;
    },
    { urls, concurrency }
  );
}

function fileNameForUrl(url, contentType) {
  const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 20);
  let ext = 'jpg';
  if (/png/i.test(contentType)) ext = 'png';
  else if (/webp/i.test(contentType)) ext = 'webp';
  else if (/gif/i.test(contentType)) ext = 'gif';
  else if (/avif/i.test(contentType)) ext = 'avif';
  else {
    const m = url.match(/\.(jpe?g|png|webp|gif|avif)(?:\?|#|$)/i);
    if (m) ext = m[1].toLowerCase().replace('jpeg', 'jpg');
  }
  return `${hash}.${ext}`;
}

async function downloadImage(dataDir, url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': browserUserAgent(),
      Referer: 'https://rutracker.org/',
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const contentType = res.headers.get('content-type') || '';
  if (!/^image\//i.test(contentType)) throw new Error(`Not an image (${contentType})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length || buf.length > 15 * 1024 * 1024) throw new Error('Image too large or empty');
  const filename = fileNameForUrl(url, contentType);
  const imagesDir = path.join(dataDir, 'images');
  fs.mkdirSync(imagesDir, { recursive: true });
  const target = path.join(imagesDir, filename);
  if (!fs.existsSync(target)) fs.writeFileSync(target, buf);
  return filename;
}

async function ensureImages(dataDir, urls, existing = []) {
  const cachedByUrl = new Map((existing || []).map((img) => [img.url, img]));
  const limited = urls.slice(0, MAX_IMAGES_PER_TOPIC);
  const results = await Promise.all(
    limited.map(async (url) => {
      const cached = cachedByUrl.get(url);
      if (cached && cached.path) {
        const base = path.basename(cached.path);
        if (fs.existsSync(path.join(dataDir, 'images', base))) return cached;
      }
      try {
        const filename = await downloadImage(dataDir, url);
        return { url, path: `/images/${filename}` };
      } catch (err) {
        // Skip broken/hotlink-protected images; gradient fallback is used in the UI.
        return null;
      }
    })
  );
  return results.filter(Boolean);
}

async function scanUpstream(state, newEvents, notify) {
  const link = (state.repos || []).find((r) => r && r.repo);
  if (!link) return;
  const repo = link.repo;
  const apiUrl = `https://api.github.com/repos/${repo}/releases?per_page=5`;
  const res = await fetch(apiUrl, {
    headers: {
      'User-Agent': 'ps5-release-watcher',
      Accept: 'application/vnd.github+json',
    },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
  const releases = await res.json();
  if (!Array.isArray(releases)) throw new Error('Unexpected GitHub releases response');
  const mapped = releases.slice(0, 5).map((r) => ({
    tag: r.tag_name,
    name: r.name,
    publishedAt: r.published_at,
    url: r.html_url,
    body: String(r.body || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(' ')
      .slice(0, 320),
  }));
  const latest = mapped[0] || null;
  const oldTag = state.upstream && state.upstream.repo === repo ? state.upstream.lastTag : null;
  state.upstream = {
    repo,
    lastTag: latest ? latest.tag : null,
    latestName: latest ? latest.name : null,
    publishedAt: latest ? latest.publishedAt : null,
    url: latest ? latest.url : `https://github.com/${repo}/releases`,
    releases: mapped,
    lastCheckedAt: new Date().toISOString(),
  };
  if (oldTag && latest && oldTag !== latest.tag) {
    const topic = state.topics[String(link.topicId)];
    const gameTitle = (topic && topic.current && topic.current.gameTitle) || repo;
    const event = store.addEvent(state, {
      type: 'new-version',
      source: 'github',
      topicId: link.topicId ? String(link.topicId) : null,
      url: latest.url,
      title: `[GitHub] ${gameTitle} ${latest.tag}`,
      gameTitle,
      gameKey: (topic && topic.current && topic.current.gameKey) || parser.normalizeGameKey(gameTitle),
      label: 'Upstream GitHub',
      from: String(oldTag).replace(/^v/i, ''),
      to: String(latest.tag).replace(/^v/i, ''),
      summary: `GitHub release ${latest.tag} published upstream (${repo})`,
    });
    newEvents.push(event);
    if (notify) notify(event);
  }
}

async function scanCategory(page, state, newEvents, notify, log) {
  const f = state.config.categoryId;
  const base = `${RUTRACKER_BASE}/viewforum.php?f=${f}`;
  const first = await fetchHtmlBatch(page, [base], 1);
  const firstHtml = first[base] && first[base].text;
  if (!firstHtml || !/data-topic_id|viewforum|RuTracker/i.test(firstHtml)) {
    throw new Error('PS5 category page did not load');
  }
  const parsed0 = parser.parseForumPage(firstHtml);
  const urls = [];
  for (let start = 50; start <= parsed0.maxStart; start += 50) {
    urls.push(`${base}&start=${start}`);
  }
  const snapshot = { ...parsed0.topics };
  if (urls.length) {
    const rest = await fetchHtmlBatch(page, urls, 4);
    for (const url of urls) {
      const entry = rest[url];
      if (!entry || !entry.text) continue;
      try {
        const parsed = parser.parseForumPage(entry.text);
        Object.assign(snapshot, parsed.topics);
      } catch (err) {
        log(`[category] parse failed for ${url}: ${err.message}`);
      }
    }
  }

  const now = new Date().toISOString();
  const oldMap = state.category.topics || {};
  if (!state.category.baselineDone) {
    for (const topic of Object.values(snapshot)) {
      state.category.topics[topic.id] = {
        ...topic,
        firstSeenAt: now,
        lastSeenAt: now,
        active: true,
      };
    }
    state.category.baselineDone = true;
    state.category.lastScanAt = now;

    let autoAdded = 0;
    let defaultTopicName = '';
    if (!state.gamesInitialized) {
      const defaultTopic =
        state.category.topics[store.DEFAULT_TOPIC_ID] ||
        Object.values(state.category.topics).find(
          (t) => /ocarina of time/i.test(t.title) && /homebrew/i.test(t.title)
        );
      if (defaultTopic) {
        defaultTopicName = defaultTopic.gameTitle || '';
        const key = defaultTopic.gameKey || parser.normalizeGameKey(defaultTopic.gameTitle);
        state.followedGames = state.followedGames || {};
        if (!state.followedGames[key]) {
          state.followedGames[key] = {
            key,
            name: defaultTopic.gameTitle,
            followedAt: now,
            default: true,
          };
        }
        for (const topic of Object.values(state.category.topics)) {
          const topicKey = topic.gameKey || parser.normalizeGameKey(topic.gameTitle);
          if (topicKey !== key) continue;
          const added = store.addTopic(state, topic.id, { auto: true, gameKey: key });
          if (!added.history.some((h) => h.summary === 'Auto-watched (followed game)')) {
            added.history.unshift({
              at: now,
              type: 'added',
              summary: 'Auto-watched (followed game)',
            });
          }
          autoAdded += 1;
        }
      }
      state.gamesInitialized = true;
    }
    log(
      `[category] baseline captured: ${Object.keys(snapshot).length} topics${autoAdded ? `, following "${defaultTopicName}" with ${autoAdded} thread(s)` : ''}`
    );
    return;
  }

  for (const old of Object.values(oldMap)) old.active = false;
  let newTopics = 0;
  let titleChanges = 0;
  for (const topic of Object.values(snapshot)) {
    const old = state.category.topics[topic.id];
    const gameKey = topic.gameKey || parser.normalizeGameKey(topic.gameTitle);
    if (!old || !old.firstSeenAt) {
      const previousVersions = [
        ...new Set(
          Object.values(state.category.topics)
            .filter((t) => t.id !== topic.id && (t.gameKey || parser.normalizeGameKey(t.gameTitle)) === gameKey)
            .flatMap((t) => t.titleVersions || [])
        ),
      ];
      state.category.topics[topic.id] = {
        ...topic,
        gameKey,
        firstSeenAt: now,
        lastSeenAt: now,
        lastChangedAt: now,
        active: true,
      };
      newTopics += 1;
      const to = topic.titleVersions && topic.titleVersions.length ? topic.titleVersions.join(', ') : null;
      let summary = `New thread opened for ${topic.gameTitle}`;
      if (to) summary += ` with version ${to}`;
      if (to && previousVersions.length && !previousVersions.includes(to)) {
        summary += ` (previous thread version${previousVersions.length > 1 ? 's' : ''}: ${previousVersions.join(', ')})`;
      }
      const event = store.addEvent(state, {
        type: 'new-topic',
        source: 'category',
        topicId: topic.id,
        url: store.topicUrl(topic.id),
        title: topic.title,
        gameTitle: topic.gameTitle,
        gameKey,
        label: to ? `v${to}` : 'New thread',
        from: null,
        to,
        summary,
      });
      newEvents.push(event);
      if (notify) notify(event);
      const followed = state.followedGames && state.followedGames[gameKey];
      if (followed && state.config.autoWatch && !state.topics[topic.id]) {
        const added = store.addTopic(state, topic.id, { auto: true, gameKey });
        added.history.unshift({
          at: now,
          type: 'added',
          summary: 'Auto-watched (new thread for followed game)',
        });
        log(`[category] auto-watching new thread ${topic.id}: ${topic.gameTitle}`);
      }
      continue;
    }

    old.active = true;
    old.lastSeenAt = now;
    old.lastPostAt = topic.lastPostAt;
    old.replies = topic.replies;
    old.pages = topic.pages;
    old.gameTitle = topic.gameTitle;
    old.gameKey = gameKey;
    old.variant = topic.variant;
    old.formats = topic.formats || old.formats || [];
    if (old.title !== topic.title) {
      const oldTitle = old.title;
      const oldVersions = (old.titleVersions || []).join(', ');
      const newVersions = (topic.titleVersions || []).join(', ');
      const versionChanged = oldVersions !== newVersions;
      old.title = topic.title;
      old.titleVersions = topic.titleVersions;
      old.lastChangedAt = now;
      titleChanges += 1;
      const event = store.addEvent(state, {
        type: versionChanged ? 'new-version' : 'title-change',
        source: 'category',
        topicId: topic.id,
        url: store.topicUrl(topic.id),
        title: topic.title,
        gameTitle: topic.gameTitle,
        gameKey,
        label: versionChanged ? 'Title version' : 'Title',
        from: versionChanged ? oldVersions || '—' : oldTitle,
        to: versionChanged ? newVersions || '—' : topic.title,
        oldTitle,
        newTitle: topic.title,
        summary: versionChanged
          ? `Title version ${oldVersions || '—'} → ${newVersions || '—'}`
          : `Topic title updated: ${topic.gameTitle}`,
      });
      newEvents.push(event);
      if (notify) notify(event);
    }
  }

  state.category.lastScanAt = now;
  log(
    `[category] scanned ${Object.keys(snapshot).length} topics (${newTopics} new, ${titleChanges} title changes)`
  );
}

const MAX_FIRMWARE_PAGES = 60;
const MAX_FIRMWARE_REPORTS = 300;

function topicCommentPageUrl(topic, pageNo) {
  if (pageNo <= 1) return topic.url;
  return `${topic.url}&start=${(pageNo - 1) * 30}`;
}

async function scanTopics(page, state, dataDir, newEvents, notify, log) {
  const ids = Object.keys(state.topics);
  if (!ids.length) return;
  const urls = ids.map((id) => state.topics[id].url);
  const results = await fetchHtmlBatch(page, urls, 3);

  // Work out which comment pages to fetch: all pages on the first pass, then
  // the last previously seen page plus any newly opened pages.
  const parsedById = new Map();
  const pagesById = new Map();
  const extraPagesById = new Map();
  const extraUrls = new Set();
  for (const id of ids) {
    const topic = state.topics[id];
    const entry = results[topic.url];
    if (!entry || !entry.text) continue;
    let parsed;
    try {
      parsed = parser.parseTopicPage(entry.text);
    } catch (_err) {
      continue;
    }
    parsedById.set(id, parsed);
    const ct = state.category.topics && state.category.topics[id];
    const categoryPages = ct
      ? ct.pages || Math.ceil(((ct.replies || 0) + 1) / 30)
      : 1;
    const totalPages = Math.max(1, parsed.pages || 1, categoryPages || 1);
    pagesById.set(id, totalPages);

    const pagesToFetch = [];
    if (!topic.firmwareInitialized) {
      for (let p = 2; p <= Math.min(totalPages, MAX_FIRMWARE_PAGES); p += 1) {
        pagesToFetch.push(p);
      }
    } else if (totalPages > MAX_FIRMWARE_PAGES) {
      for (let p = Math.max(2, totalPages - 2); p <= totalPages; p += 1) {
        pagesToFetch.push(p);
      }
    } else {
      const prev = Math.max(1, Math.min(topic.firmwareScannedPages || totalPages, totalPages));
      for (let p = Math.max(2, prev); p <= totalPages; p += 1) {
        pagesToFetch.push(p);
      }
    }
    if (pagesToFetch.length) {
      const list = pagesToFetch.map((pageNo) => ({
        pageNo,
        url: topicCommentPageUrl(topic, pageNo),
      }));
      extraPagesById.set(id, list);
      for (const item of list) extraUrls.add(item.url);
    }
  }

  const extraResults = extraUrls.size
    ? await fetchHtmlBatch(page, [...extraUrls], 3)
    : {};

  for (const id of ids) {
    const topic = state.topics[id];
    const now = new Date().toISOString();
    const entry = results[topic.url];
    if (!entry || !entry.text) {
      topic.lastError = (entry && entry.error) || 'No response from rutracker';
      topic.lastCheckedAt = now;
      continue;
    }
    let parsed;
    try {
      parsed = parsedById.get(id) || parser.parseTopicPage(entry.text);
    } catch (err) {
      topic.lastError = err.message;
      topic.lastCheckedAt = now;
      log(`[topic ${id}] parse failed: ${err.message}`);
      continue;
    }
    const old = topic.current;
    const change = old ? parser.detectTopicChanges(old, parsed) : null;

    // Keep the cached magnet hash in sync with the thread's current torrent.
    // The topic HTML is already fetched above, so this costs no extra request.
    const magnet = extractMagnetFromHtml(entry.text);
    const magnetHash = magnet ? parseMagnetHash(magnet) : null;
    let torrentHashChanged = false;
    let previousTorrentHash = null;
    state.qbtLinks = state.qbtLinks || {};
    state.qbtMagnetMisses = state.qbtMagnetMisses || {};
    if (magnetHash) {
      if (state.qbtLinks[id] !== magnetHash) {
        const had = Boolean(state.qbtLinks[id]);
        previousTorrentHash = state.qbtLinks[id] || null;
        state.qbtLinks[id] = magnetHash;
        if (had) {
          torrentHashChanged = true;
          topic.torrentUpdatedAt = now;
          topic.torrentPreviousHash = previousTorrentHash;
          log(`[topic ${id}] magnet hash changed — using the updated torrent`);
        } else {
          log(`[topic ${id}] cached magnet hash from topic page`);
        }
      }
      if (state.qbtMagnetMisses[id]) delete state.qbtMagnetMisses[id];
    } else if (state.qbtLinks[id] && old && change) {
      delete state.qbtLinks[id];
      log(`[topic ${id}] torrent removed from post — cleared cached magnet hash`);
    }

    const imageUrls = parsed.images.slice(0, MAX_IMAGES_PER_TOPIC);
    topic.imageUrls = imageUrls;
    topic.images = await ensureImages(dataDir, imageUrls, topic.images || []);

    const gameKey =
      (parsed.versions && parsed.versions.gameKey) ||
      parser.normalizeGameKey(parsed.gameTitle) ||
      topic.gameKey;
    topic.gameKey = gameKey;
    topic.current = {
      title: parsed.title,
      gameTitle: parsed.gameTitle,
      gameKey,
      variant: parsed.variant,
      formats: parsed.formats,
      versions: parsed.versions,
      displayVersion: parsed.displayVersion,
      updateEntries: parsed.updateEntries,
      latestUpdate: parsed.latestUpdate,
      editStamp: parsed.editStamp,
      updateEditStamp: parsed.updateEditStamp,
      postTime: parsed.postTime,
      firstHash: parsed.firstHash,
      updateHash: parsed.updateHash,
    };
    topic.lastCheckedAt = now;
    topic.lastError = null;

    // Extract firmware compatibility mentions from comment pages.
    const existingReports = Array.isArray(topic.firmwareReports) ? topic.firmwareReports : [];
    const existingIds = new Set(existingReports.map((r) => r.id));
    const isFirmwareBaseline = !topic.firmwareInitialized;
    const reportMap = new Map(existingReports.map((r) => [r.id, r]));
    const addReports = (list) => {
      for (const report of list) {
        if (!reportMap.has(report.id)) {
          reportMap.set(report.id, { ...report, foundAt: now });
        }
      }
    };
    try {
      addReports(parser.extractFirmwareReports(entry.text, { skipFirst: true }));
    } catch (err) {
      log(`[topic ${id}] comment parse failed: ${err.message}`);
    }
    for (const item of extraPagesById.get(id) || []) {
      const extra = extraResults[item.url];
      if (!extra || !extra.text) continue;
      try {
        addReports(parser.extractFirmwareReports(extra.text, { skipFirst: false }));
      } catch (err) {
        log(`[topic ${id}] comment page ${item.pageNo} parse failed: ${err.message}`);
      }
    }
    const newReports = [...reportMap.values()].filter((r) => !existingIds.has(r.id));
    topic.firmwareReports = [...reportMap.values()]
      .sort(
        (a, b) =>
          Number(b.postId) - Number(a.postId) || String(b.version).localeCompare(String(a.version))
      )
      .slice(0, MAX_FIRMWARE_REPORTS);
    topic.firmwareInitialized = true;
    topic.firmwareScannedPages = pagesById.get(id) || parsed.pages || 1;
    topic.firmwareLastScanAt = now;

    try {
      const tr = await translate.translateReports(topic.firmwareReports, {
        log: (msg) => log(`[topic ${id}] ${msg}`),
      });
      if (tr.translated) {
        log(`[topic ${id}] translated ${tr.translated} firmware snippet(s) to English`);
      }
    } catch (err) {
      log(`[topic ${id}] translation failed: ${err.message}`);
    }

    if (!isFirmwareBaseline && newReports.length && state.config.myFirmware) {
      const myFirmware = state.config.myFirmware;
      const followed = Boolean(
        state.followedGames && (state.followedGames[gameKey] || state.followedGames[topic.gameKey])
      );
      if (followed) {
        const matching = newReports.filter((r) =>
          parser.firmwareMatches(myFirmware, r.version)
        );
        const byPostId = new Map();
        for (const report of matching) {
          if (!byPostId.has(report.postId)) byPostId.set(report.postId, report);
        }
        for (const report of byPostId.values()) {
          const event = store.addEvent(state, {
            type: 'firmware',
            source: 'topic',
            topicId: topic.id,
            url: report.url,
            title: parsed.title,
            gameTitle: parsed.gameTitle,
            gameKey,
            label: `Firmware ${report.version}`,
            from: null,
            to: report.version,
            firmwareVersion: report.version,
            commentStatus: report.status,
            summary: `New comment mentions firmware ${report.version}: ${
              report.snippetEn || report.snippet
            }`.slice(0, 500),
          });
          newEvents.push(event);
          if (notify) notify(event);
          log(`[topic ${id}] firmware ${report.version} mentioned in comment ${report.postId}`);
        }
      }
    }

    if (!old) {
      topic.history.unshift({
        at: now,
        type: 'baseline',
        summary: `Tracking started — ${parsed.displayVersion || 'version not detected'}`,
      });
    } else if (change) {
      topic.history.unshift({
        at: now,
        type: change.type,
        label: change.label,
        from: change.from,
        to: change.to,
        summary: change.summary,
      });
      if (topic.history.length > 20) topic.history.length = 20;
      const event = store.addEvent(state, {
        type: change.type,
        source: 'topic',
        topicId: topic.id,
        url: topic.url,
        title: parsed.title,
        gameTitle: parsed.gameTitle,
        gameKey,
        label: change.label,
        from: change.from,
        to: change.to,
        summary: change.summary,
      });
      newEvents.push(event);
      if (notify) notify(event);
      log(`[topic ${id}] ${change.summary}`);
    }

    if (torrentHashChanged) {
      const fromHash = previousTorrentHash || null;
      const toHash = state.qbtLinks[id] || null;
      const shortHash = (value) => (value ? `${value.slice(0, 8)}…` : '—');
      const summary = `Torrent updated in the post (magnet hash changed ${shortHash(fromHash)} → ${shortHash(
        toHash
      )}) — add the updated torrent to qBittorrent`;
      topic.history.unshift({
        at: now,
        type: 'torrent-update',
        summary,
      });
      if (topic.history.length > 20) topic.history.length = 20;
      const event = store.addEvent(state, {
        type: 'torrent-update',
        source: 'topic',
        topicId: topic.id,
        url: topic.url,
        title: parsed.title,
        gameTitle: parsed.gameTitle,
        gameKey,
        label: 'Torrent updated',
        from: fromHash,
        to: toHash,
        summary,
      });
      newEvents.push(event);
      if (notify) notify(event);
      log(`[topic ${id}] torrent updated — magnet hash changed`);
    }
  }
}

async function scanAll(state, dataDir, options = {}) {
  return withBrowserLock(() => scanAllExclusive(state, dataDir, options));
}

async function scanAllExclusive(state, dataDir, { notify, log = console.log } = {}) {
  const started = Date.now();
  const newEvents = [];
  state.meta.scanning = true;
  state.meta.scanStartedAt = new Date(started).toISOString();
  state.meta.lastError = null;
  store.saveState(dataDir, state);
  let ctx = null;
  try {
    try {
      await scanUpstream(state, newEvents, notify);
    } catch (err) {
      log(`[upstream] ${err.message}`);
    }
    ctx = await launchContext(dataDir);
    const page = await preparePage(ctx);
    try {
      if (state.config.categoryEnabled) {
        await scanCategory(page, state, newEvents, notify, log);
      }
    } catch (err) {
      state.meta.lastError = `Category: ${err.message}`;
      log(`[category] ${err.message}`);
    }
    try {
      await scanTopics(page, state, dataDir, newEvents, notify, log);
    } catch (err) {
      state.meta.lastError = state.meta.lastError
        ? `${state.meta.lastError}; Topics: ${err.message}`
        : `Topics: ${err.message}`;
      log(`[topics] ${err.message}`);
    }
  } catch (err) {
    state.meta.lastError = err.message || String(err);
    log(`[scan] ${state.meta.lastError}`);
  } finally {
    if (ctx) {
      try {
        await ctx.close();
      } catch (_err) {
        // ignore close failures
      }
    }
    const finished = Date.now();
    state.meta.scanning = false;
    state.meta.scanStartedAt = null;
    state.meta.lastScanAt = new Date(finished).toISOString();
    state.meta.lastScanDurationMs = finished - started;
    state.meta.nextScanAt = new Date(
      finished + state.config.intervalMinutes * 60000
    ).toISOString();
    store.saveState(dataDir, state);
  }
  return { events: newEvents, durationMs: Date.now() - started };
}

function decodeHtmlAttribute(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&#0*38;/g, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'");
}

function extractMagnetFromHtml(html) {
  const match = String(html || '').match(/href\s*=\s*("|')(magnet:\?[^"']+)\1/i);
  return match ? decodeHtmlAttribute(match[2]) : null;
}

// Fetches topic pages in the existing Cloudflare-cleared browser profile and
// returns each thread's public magnet link (if the thread has a torrent attached).
// Returns { [topicId]: { magnet: string|null, error: string|null } }.
async function fetchTopicsMagnets(dataDir, rawIds) {
  const ids = [
    ...new Set(
      (Array.isArray(rawIds) ? rawIds : [rawIds])
        .map((id) => String(id || '').trim())
        .filter((id) => /^\d{5,12}$/.test(id))
    ),
  ];
  const out = {};
  if (!ids.length) return out;
  const urls = ids.map((id) => `${RUTRACKER_BASE}/viewtopic.php?t=${id}`);
  return withBrowserLock(async () => {
    let ctx = null;
    try {
      ctx = await launchContext(dataDir);
      const page = await preparePage(ctx);
      const results = await fetchHtmlBatch(page, urls, Math.min(3, urls.length));
      ids.forEach((id, idx) => {
        const entry = results[urls[idx]];
        if (!entry) {
          out[id] = { magnet: null, error: 'No response from rutracker' };
        } else if (entry.error) {
          out[id] = { magnet: null, error: entry.error };
        } else if (entry.status !== 200) {
          out[id] = {
            magnet: null,
            error: `RuTracker returned HTTP ${entry.status} while fetching the magnet link`,
          };
        } else {
          out[id] = { magnet: extractMagnetFromHtml(entry.text), error: null };
        }
      });
      return out;
    } finally {
      if (ctx) {
        try {
          await ctx.close();
        } catch (_err) {
          // ignore close failures
        }
      }
    }
  });
}

async function fetchTopicMagnet(dataDir, rawId) {
  const id = String(rawId || '').trim();
  if (!/^\d{5,12}$/.test(id)) throw new Error('Invalid rutracker topic ID');
  const results = await fetchTopicsMagnets(dataDir, [id]);
  const entry = results[id];
  if (!entry) throw new Error('No response from rutracker');
  if (entry.error) throw new Error(entry.error);
  return entry.magnet;
}

module.exports = {
  scanAll,
  fetchTopicMagnet,
  fetchTopicsMagnets,
  extractMagnetFromHtml,
  RUTRACKER_BASE,
};
