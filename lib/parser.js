'use strict';

const crypto = require('crypto');
const cheerio = require('cheerio');

function sha1(value) {
  return crypto.createHash('sha1').update(String(value)).digest('hex');
}

function cleanText($el) {
  const $c = $el.clone();
  $c.find('script, style').remove();
  $c.find('br').replaceWith('\n');
  // Append a newline after block elements so lines stay readable.
  $c.find('div, p, li, tr, h1, h2, h3, h4, ul, ol').append('\n');
  return $c
    .text()
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function gameNameFromTitle(title) {
  if (!title) return 'Untitled release';
  let t = String(title).replace(/\s+/g, ' ').trim();
  // Strip repeated leading platform/category tags like [PS5]
  while (/^\[[^\]]+\]\s*/.test(t)) {
    t = t.replace(/^\[[^\]]+\]\s*/, '');
  }
  // Release metadata is usually in a trailing bracket group.
  const bracket = t.indexOf(' [');
  if (bracket > 0) t = t.slice(0, bracket).trim();
  return t || title;
}

function normalizeGameKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[’'`]/g, "'")
    .replace(/[^a-z0-9а-яё']+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractVariant(title, gameTitle) {
  let t = String(title || '').replace(/\s+/g, ' ').trim();
  while (/^\[[^\]]+\]\s*/.test(t)) t = t.replace(/^\[[^\]]+\]\s*/, '');
  if (gameTitle && t.toLowerCase().startsWith(gameTitle.toLowerCase())) {
    t = t.slice(gameTitle.length).trim();
  }
  const bracket = t.match(/^\[([\s\S]*)\]/);
  if (bracket) t = bracket[1];
  return t.replace(/^\[|\]$/g, '').trim();
}

function extractFormats(title, variant) {
  const found = [];
  const add = (name) => {
    if (name && !found.includes(name)) found.push(name);
  };
  const parts = String(variant || '')
    .split(/\s*\/\s*/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const full = `${variant || ''} ${title || ''}`.toLowerCase();

  for (const part of parts) {
    if (/compressed\s+folder/.test(part)) {
      if (/7z/.test(part)) add('Folder (7z)');
      else if (/zip/.test(part)) add('Folder (ZIP)');
      else if (/rar/.test(part)) add('Folder (RAR)');
      else add('Compressed folder');
      continue;
    }
    if (/^fpkg$/.test(part)) add('FPKG');
    else if (/^ffpkg$/.test(part)) add('ffpkg');
    else if (/^pkg$/.test(part)) add('PKG');
    else if (/^folder$/.test(part)) add('Folder');
    else if (/^ext4$/.test(part)) add('ext4');
    else if (/^exfat$/.test(part)) add('exFAT');
    else if (/^iso$/.test(part)) add('ISO');
    else if (/^ffpfsc$/.test(part)) add('ffpfsc');
    else if (/^wine$/.test(part)) add('Wine');
    else if (/^7z$/.test(part)) add('7z');
    else if (/^zip$/.test(part)) add('ZIP');
    else if (/^rar$/.test(part)) add('RAR');
  }

  // Fallback for formats mentioned outside the bracket metadata.
  if (/\bext4\b/.test(full)) add('ext4');
  if (/\bexfat\b/.test(full)) add('exFAT');
  if (/\bfpkg\b/.test(full)) add('FPKG');
  if (/\bffpkg\b/.test(full)) add('ffpkg');
  if (/\biso\b/.test(full) && !/iso.*(?:region|repack)/i.test(full)) add('ISO');
  if (/\bfolder\b/.test(full) && !found.some((f) => /folder/i.test(f))) add('Folder');
  if (/\b7z\b/.test(full) && !found.some((f) => /7z/i.test(f))) add('7z');
  return found;
}

function extractTitleVersions(title) {
  if (!title) return [];
  const found = [];
  const matches = String(title).matchAll(/\bv?(\d+(?:\.\d+){1,3})\b/gi);
  for (const m of matches) {
    const version = m[1];
    // Ignore years or plain large numbers accidentally matched in a title.
    const first = Number(version.split('.')[0]);
    if (first >= 1900 && first <= 2100) continue;
    if (!found.includes(version)) found.push(version);
  }
  return found;
}

function extractLoaderInfo(firstText) {
  let m = firstText.match(/Longshot\s+Oberon\s+v?([0-9]+(?:\.[0-9]+)+)/i);
  if (m) {
    return { name: 'Longshot Oberon', version: m[1], label: `Longshot Oberon ${m[1]}` };
  }
  // Generic release line, e.g. "Релиз собран на кастомном DKB 0.4.2"
  m = firstText.match(/Релиз\s+собран[^\n]*?(?:кастомн\w*\s+)?([A-Za-zА-Яа-я][A-Za-zА-Яа-я0-9 ._-]{1,48}?)\s+v?([0-9]+(?:\.[0-9]+)+)/i);
  if (m) {
    const name = m[1].trim();
    const version = m[2];
    return { name, version, label: `${name} ${version}` };
  }
  // e.g. "ОБНОВЛЕННО ДО ВЕРСИИ РЕКОМПИЛЯТОРА 0.4.2"
  m = firstText.match(/версии\s+рекомпилятора\s+v?([0-9]+(?:\.[0-9]+)+)/i);
  if (m) {
    const version = m[1];
    return { name: 'Рекомпилятор', version, label: `Рекомпилятор ${version}` };
  }
  return null;
}

function extractVersions(title, firstText, updateEntries) {
  const loader = extractLoaderInfo(firstText || '');
  let gameVersion = null;
  const gm = (firstText || '').match(/Версия\s+игры\s*:\s*([^\n]+)/i);
  if (gm) gameVersion = gm[1].trim();

  let loaderName = null;
  let loaderVersion = null;
  let loaderLabel = null;
  if (loader) {
    loaderName = loader.name;
    loaderVersion = loader.version;
    loaderLabel = loader.label;
  }

  if (!loaderVersion && Array.isArray(updateEntries)) {
    for (const entry of updateEntries) {
      const text = `${entry.date} ${entry.summary}`;
      const um = text.match(/Longshot\s+Oberon(?:\s+до)?\s+v?([0-9]+(?:\.[0-9]+)+)/i);
      if (um) {
        loaderName = 'Longshot Oberon';
        loaderVersion = um[1];
        loaderLabel = `Longshot Oberon ${um[1]}`;
        break;
      }
    }
  }

  const titleVersions = extractTitleVersions(title);
  const displayVersion = loaderLabel || (titleVersions.length ? titleVersions[0] : null) || gameVersion || null;

  return {
    loaderName,
    loaderVersion,
    loaderLabel,
    gameVersion,
    titleVersions,
    displayVersion,
    tokens: [
      loaderLabel,
      gameVersion ? `game ${gameVersion}` : null,
      titleVersions.length ? `title ${titleVersions.join('/')}` : null,
    ].filter(Boolean),
  };
}

function parseUpdateLog(text) {
  if (!text) return [];
  const lines = text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const entries = [];
  let current = null;
  for (const line of lines) {
    if (/^\d{1,2}[./]\d{1,2}[./]\d{2,4}/.test(line) || /^\d{1,2}\s+[А-Яа-яA-Za-z]+\s+\d{4}/.test(line)) {
      if (current) entries.push(current);
      current = { date: line, lines: [] };
    } else if (current) {
      if (current.lines.length < 4) current.lines.push(line);
    }
  }
  if (current) entries.push(current);
  return entries.slice(0, 12).map((e) => ({
    date: e.date,
    summary: e.lines.join(' ').slice(0, 400),
  }));
}

function normalizeFirmwareVersion(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase()
    .replace(',', '.');
  const m = raw.match(/^(\d{1,2})\.(\d{1,2}|xx)$/);
  if (!m) return null;
  const major = parseInt(m[1], 10);
  if (!Number.isFinite(major) || major < 1 || major > 19) return null;
  if (m[2] === 'xx') return `${major}.xx`;
  const minor = m[2].length === 1 ? `${m[2]}0` : m[2];
  return `${major}.${minor}`;
}

function firmwareMatches(a, b) {
  const na = normalizeFirmwareVersion(a);
  const nb = normalizeFirmwareVersion(b);
  if (!na || !nb) return false;
  const [majorA, minorA] = na.split('.');
  const [majorB, minorB] = nb.split('.');
  if (majorA !== majorB) return false;
  if (minorA === 'xx' || minorB === 'xx') return true;
  return na === nb;
}

const FIRMWARE_TOKEN_RE =
  /(?<![\d._A-Za-zА-Яа-я])(?:[2-9]|1[0-9])\.(?:\d{1,2}|xx)(?![\d_A-Za-zА-Яа-я])(?!\.\d)/gi;
const FIRMWARE_BAD_PREV_RE =
  /(?:longshot|oberon|kstuff(?:-ng)?|etahen|y2jb|fsr|shadowmount\w*|sm\+|smp|webman|goldhen|relapse|elnino|autoloader|payload|ps5upload|ps5craft|fps|фпс|кадр\w*|версия игры|game version|версия|version|v)$/i;
const FIRMWARE_WORD_RE = /(прошивк|firmware|\bFW\b|\bOFW\b|\bHFW\b|\bПО\b)/i;
const FIRMWARE_STATUS_RE =
  /(работает|запуска|заработа|завел|завёл|играбель|играется|играю|отлично|нормально|всё ок|все ок|без проблем|ид[её]т|вылета|краш|зависа|ошибк|невозможно|отсутствуют основные права|лок на|демо|demo|ч[её]рн|black\s*screen|не\s+работа|не\s+запуска|не\s+старту|проблем)/i;
const FIRMWARE_NEG_RE =
  /(не\s+(?:работа|запуска|старту|ид[её]т|завел|завёл|груз|играется|поддерж|совместим|устанавлива|хочет)|не\s+заработал|вылета|краш|зависа|ошибк|невозможно|отсутствуют основные права|ч[её]рн(?:ый)?\s*экран|black\s*screen|demo\s*режим|демо\s*режим|лок на|(?:проблемы|проблема|проблему)\s+(?:с|при|на))/i;
const FIRMWARE_POS_RE =
  /(работает|запускается|запустил|запустилась|запустилось|запустится|заработал|заработает|завелось|играбельно|играется|играю|поиграл|отлично|нормально|всё ок|все ок|без проблем|ид[её]т|полёт нормальный|летает|шикарно)/i;

function extractFirmwareVersions(text) {
  const scan = String(text || '').replace(/https?:\/\/\S+/gi, ' ');
  const found = [];
  const seen = new Set();
  FIRMWARE_TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = FIRMWARE_TOKEN_RE.exec(scan))) {
    const raw = match[0];
    const prev = scan.slice(Math.max(0, match.index - 32), match.index).trim();
    const next = scan.slice(match.index + raw.length, match.index + raw.length + 18);
    if (FIRMWARE_BAD_PREV_RE.test(prev)) continue;
    if (/^\s*(?:fps|фпс|кадр|gb|гб|mb|мб|tb|тб|гиг|%)/i.test(next)) continue;
    const around = scan.slice(
      Math.max(0, match.index - 160),
      match.index + raw.length + 160
    );
    if (!FIRMWARE_WORD_RE.test(around) && !FIRMWARE_STATUS_RE.test(around) && !/\?/.test(around)) {
      continue;
    }
    const version = normalizeFirmwareVersion(raw);
    if (!version || seen.has(version)) continue;
    seen.add(version);
    found.push({ version, raw });
  }
  return found;
}

function classifyFirmwareStatus(text) {
  const t = String(text || '');
  if (FIRMWARE_NEG_RE.test(t)) return 'issues';
  if (/\?\s*$/.test(t) || /(?:^|\s)(?:кто|подскажите|подскаж|когда|будет ли|возможно ли|у кого|работает ли|запустится ли)\b[^?]*\?/i.test(t)) {
    return 'question';
  }
  if (FIRMWARE_POS_RE.test(t)) return 'works';
  return 'mention';
}

function commentBodyText($, el) {
  const $c = $(el).clone();
  $c.find('.q-wrap, .sp-wrap, script, style').remove();
  $c.find('br').replaceWith('\n');
  $c.find('div, p, li, tr, h1, h2, h3, h4, ul, ol').append('\n');
  return $c
    .text()
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

// Extracts firmware-version mentions from replies (not the topic header).
// Quoted posts and signatures are stripped so old mentions are not repeated.
function extractFirmwareReports(html, { skipFirst = false } = {}) {
  const $ = cheerio.load(html);
  const reports = [];
  $('.post_body').each((idx, el) => {
    if (skipFirst && idx === 0) return;
    const $el = $(el);
    const rawId = $el.attr('id') || '';
    const idMatch = rawId.match(/p-(\d+)/);
    if (!idMatch) return;
    const postId = idMatch[1];
    const $row = $el.closest('tr');
    const date = ($row.find('.p-link').first().text() || '').replace(/\s+/g, ' ').trim();
    const text = commentBodyText($, el);
    if (!text) return;
    const versions = extractFirmwareVersions(text);
    if (!versions.length) return;
    if (!FIRMWARE_WORD_RE.test(text) && !FIRMWARE_STATUS_RE.test(text) && !/\?/.test(text)) return;
    const status = classifyFirmwareStatus(text);
    const flat = text
      .replace(/https?:\/\/\S+/gi, '[link]')
      .replace(/\s+/g, ' ')
      .trim();
    const snippet = flat.length > 280 ? `${flat.slice(0, 277).trimEnd()}…` : flat;
    for (const { version } of versions) {
      reports.push({
        id: `${postId}:${version}`,
        postId,
        version,
        status,
        date,
        snippet,
        url: `https://rutracker.org/forum/viewtopic.php?p=${postId}#${postId}`,
      });
    }
  });
  return reports;
}

function upgradeImageUrl(input) {
  if (!input) return null;
  let url = String(input).trim();
  if (url.startsWith('//')) url = `https:${url}`;
  if (!/^https?:\/\//i.test(url)) return null;
  // imageban thumbnails -> full-size image
  const m = url.match(/^(https?:\/\/i\d+\.imageban\.ru)\/thumbs\/(\d{4})\.(\d{2})\.(\d{2})\/(.+)$/i);
  if (m) return `${m[1]}/out/${m[2]}/${m[3]}/${m[4]}/${m[5]}`;
  return url;
}

function isWantedImage(url) {
  if (!url) return false;
  if (!/^https?:\/\//i.test(url)) return false;
  if (/static\.rutracker\.cc|rutracker\.org\/favicon|yadro\.ru|counter\.|smile|icon_|logo/i.test(url)) return false;
  if (/\.(jpe?g|png|webp|gif|avif)(\?|#|$)/i.test(url)) return true;
  return /imageban\.ru|fastpic\.org/i.test(url);
}

function extractImages($, $body) {
  const raw = [];
  // Post images are often lazy placeholder <var class="postImg" title="...">
  $body.find('var.postImg').each((_, el) => {
    const title = $(el).attr('title');
    if (title) raw.push(title);
  });
  $body.find('img').each((_, el) => {
    const src = $(el).attr('src');
    if (src) raw.push(src);
  });
  $body.find('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (href && /\.(jpe?g|png|webp|gif)(\?|$)/i.test(href)) raw.push(href);
  });
  const result = [];
  for (const item of raw) {
    const url = upgradeImageUrl(item);
    if (!url || !isWantedImage(url)) continue;
    if (!result.includes(url)) result.push(url);
    if (result.length >= 8) break;
  }
  return result;
}

function extractEditStamp(headerRaw) {
  if (!headerRaw) return null;
  const m = headerRaw.match(/ред\.\s*([^)]+)/i);
  if (m) return m[1].trim();
  const ts = headerRaw.match(/\d{2}-[А-Яа-яA-Za-z]{3}-\d{2}\s+\d{2}:\d{2}/);
  return ts ? ts[0] : null;
}

function stripTagText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function parseForumPage(html) {
  const $ = cheerio.load(html);
  const topics = {};
  $('tr[data-topic_id]').each((_, tr) => {
    const $tr = $(tr);
    const id = $tr.attr('data-topic_id');
    if (!id) return;
    const title =
      stripTagText($tr.find(`a#tt-${id}`).first().text()) ||
      stripTagText($tr.find('.torTopic a').first().text());
    if (!title) return;
    const replies = parseInt(stripTagText($tr.find('.vf-col-replies span').first().text()), 10) || 0;
    const lastPostAt = stripTagText($tr.find('.vf-col-last-post p').first().text()) || null;
    const pagesRaw = $tr.find('.topicPG a').map((__, a) => {
      const m = ($(a).attr('href') || '').match(/start=(\d+)/);
      return m ? parseInt(m[1], 10) : 0;
    }).get();
    const maxStart = pagesRaw.length ? Math.max(...pagesRaw) : 0;
    const pages = Math.floor(maxStart / 30) + 1;
    const gameTitle = gameNameFromTitle(title);
    const variant = extractVariant(title, gameTitle);
    topics[id] = {
      id,
      title,
      gameTitle,
      gameKey: normalizeGameKey(gameTitle),
      variant,
      formats: extractFormats(title, variant),
      titleVersions: extractTitleVersions(title),
      lastPostAt,
      replies,
      pages,
    };
  });
  const starts = [...String(html).matchAll(/viewforum\.php\?f=\d+(?:&amp;|&)start=(\d+)/g)].map((m) => parseInt(m[1], 10));
  return { topics, maxStart: starts.length ? Math.max(...starts) : 0 };
}

function parseTopicPage(html) {
  const $ = cheerio.load(html);
  const title =
    stripTagText($('#topic-title').first().text()) ||
    stripTagText($('title').first().text().replace(/\s*::.*$/, ''));
  const posts = [];
  $('.post_body').each((_, el) => {
    const $el = $(el);
    const $row = $el.closest('tr');
    const headerRaw = stripTagText($row.find('.posted_since').first().text()) ||
      stripTagText($row.find('.post-time').first().text());
    const postTime = stripTagText($row.find('.p-link').first().text()) || null;
    posts.push({
      id: $el.attr('id') || null,
      text: cleanText($el),
      headerRaw,
      editStamp: extractEditStamp(headerRaw),
      postTime,
    });
  });
  if (!posts.length) {
    throw new Error('No posts found on rustracker page (challenge or different layout)');
  }
  const first = posts[0];
  let updatePost = null;
  for (let i = 1; i < Math.min(posts.length, 6); i += 1) {
    if (/(ОБНОВЛЕНИ|ОБНОВЛЕНИЯ|\bUPDATES?\b)/i.test(posts[i].text)) {
      updatePost = posts[i];
      break;
    }
  }
  const updateEntries = updatePost ? parseUpdateLog(updatePost.text) : [];
  const versions = extractVersions(title, first.text, updateEntries);
  const $firstBody = $('.post_body').first();
  const images = extractImages($, $firstBody);
  const gameTitle = gameNameFromTitle(title);
  const variant = extractVariant(title, gameTitle);
  const starts = [
    ...String(html).matchAll(/viewtopic\.php\?[^"'\s]*?(?:&amp;|&)start=(\d+)/g),
  ].map((m) => parseInt(m[1], 10));
  const pages = starts.length ? Math.floor(Math.max(...starts) / 30) + 1 : 1;

  return {
    title,
    pages,
    gameTitle,
    variant,
    formats: extractFormats(title, variant),
    firstPostId: first.id,
    updatePostId: updatePost ? updatePost.id : null,
    editStamp: first.editStamp,
    updateEditStamp: updatePost ? updatePost.editStamp : null,
    postTime: first.postTime,
    firstHash: sha1(first.text),
    updateHash: updatePost ? sha1(`${updatePost.text}\n${updatePost.editStamp || ''}`) : null,
    versions,
    displayVersion: versions.displayVersion,
    updateEntries,
    latestUpdate: updateEntries[0] || null,
    images,
  };
}

// Compare two parsed topic snapshots and describe the changes.
function detectTopicChanges(oldSnap, newSnap) {
  if (!oldSnap) return null;
  const oldV = oldSnap.versions || {};
  const newV = newSnap.versions || {};
  const changes = [];

  if ((oldV.loaderVersion || null) !== (newV.loaderVersion || null)) {
    changes.push({
      kind: 'version',
      label: newV.loaderName || oldV.loaderName || 'Version',
      from: oldV.loaderVersion || '—',
      to: newV.loaderVersion || '—',
      text: `${newV.loaderName || 'Version'} ${oldV.loaderVersion || '—'} → ${newV.loaderVersion || '—'}`,
    });
  }

  if ((oldV.gameVersion || null) !== (newV.gameVersion || null)) {
    changes.push({
      kind: 'version',
      label: 'Game version',
      from: oldV.gameVersion || '—',
      to: newV.gameVersion || '—',
      text: `Game version ${oldV.gameVersion || '—'} → ${newV.gameVersion || '—'}`,
    });
  }

  const oldTitleVersions = (oldV.titleVersions || []).join(', ');
  const newTitleVersions = (newV.titleVersions || []).join(', ');
  if (oldTitleVersions !== newTitleVersions) {
    changes.push({
      kind: 'version',
      label: 'Title version',
      from: oldTitleVersions || '—',
      to: newTitleVersions || '—',
      text: `Title version ${oldTitleVersions || '—'} → ${newTitleVersions || '—'}`,
    });
  }

  const oldTop = oldSnap.updateEntries && oldSnap.updateEntries[0];
  const newTop = newSnap.updateEntries && newSnap.updateEntries[0];
  const oldTopKey = oldTop ? `${oldTop.date}|${oldTop.summary}` : '';
  const newTopKey = newTop ? `${newTop.date}|${newTop.summary}` : '';
  if (oldTopKey !== newTopKey && newTop) {
    changes.push({
      kind: 'log',
      label: 'Update log',
      from: oldTop ? oldTop.date : '—',
      to: newTop.date,
      text: `Update log ${newTop.date}: ${newTop.summary}`.trim(),
    });
  }

  const titleChanged = (oldSnap.title || '') !== (newSnap.title || '');
  if (titleChanged) {
    changes.push({
      kind: 'title',
      label: 'Title',
      from: oldSnap.title || '—',
      to: newSnap.title || '—',
      text: `Title updated`,
    });
  }

  const contentChanged =
    oldSnap.firstHash !== newSnap.firstHash ||
    oldSnap.updateHash !== newSnap.updateHash ||
    (oldSnap.editStamp || null) !== (newSnap.editStamp || null) ||
    (oldSnap.updateEditStamp || null) !== (newSnap.updateEditStamp || null);

  if (!changes.length && !contentChanged) return null;

  if (!changes.length) {
    changes.push({
      kind: 'edit',
      label: 'Edited',
      from: oldSnap.editStamp || '—',
      to: newSnap.editStamp || oldSnap.editStamp || '—',
      text: newSnap.editStamp ? `Post updated (edited ${newSnap.editStamp})` : 'Post updated',
    });
  }

  const primary = changes.find((c) => c.kind === 'version' || c.kind === 'log') || changes[0];
  const hasVersion = changes.some((c) => c.kind === 'version');
  return {
    type: hasVersion || (primary.kind === 'log' && newTop) ? 'new-version' : 'update',
    label: primary.label,
    from: primary.from,
    to: primary.to,
    summary: changes.map((c) => c.text).join(' · ').slice(0, 500),
    changes,
  };
}

module.exports = {
  sha1,
  cleanText,
  gameNameFromTitle,
  normalizeGameKey,
  extractVariant,
  extractFormats,
  extractTitleVersions,
  extractVersions,
  normalizeFirmwareVersion,
  firmwareMatches,
  extractFirmwareVersions,
  classifyFirmwareStatus,
  extractFirmwareReports,
  parseUpdateLog,
  upgradeImageUrl,
  extractImages,
  parseForumPage,
  parseTopicPage,
  detectTopicChanges,
};
