'use strict';

const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const BING_PAGE = 'https://www.bing.com/translator';
const MYMEMORY_ENDPOINT = 'https://api.mymemory.translated.net/get';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CYRILLIC_RE = /[А-Яа-яЁё]/;
const TRANSLATION_CONCURRENCY = 3;
const PROVIDER_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 2000;

let googleBlockedUntil = 0;
let bingSession = null;
const translationCache = new Map();

function needsTranslation(text) {
  return CYRILLIC_RE.test(String(text || ''));
}

async function requestGoogle(text) {
  const body = new URLSearchParams({
    client: 'gtx',
    sl: 'auto',
    tl: 'en',
    dt: 't',
    q: text,
  });
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'User-Agent': 'ps5-release-watcher',
    },
    body,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Translation HTTP ${res.status}`);
  const data = await res.json();
  const segments = Array.isArray(data && data[0]) ? data[0] : [];
  const translated = segments
    .map((part) => (Array.isArray(part) && typeof part[0] === 'string' ? part[0] : ''))
    .join('')
    .trim();
  if (!translated) throw new Error('Empty translation response');
  return translated;
}

async function getBingSession(force = false) {
  const ttl = bingSession && bingSession.ttl ? Math.min(bingSession.ttl, 45 * 60 * 1000) : 45 * 60 * 1000;
  if (!force && bingSession && Date.now() - bingSession.fetchedAt < ttl) return bingSession;
  const res = await fetch(BING_PAGE, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Bing translation session HTTP ${res.status}`);
  const html = await res.text();
  const ig = (html.match(/IG:"([^"]+)"/) || [])[1];
  const abuse = html.match(/params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)",(\d+)\]/);
  if (!ig || !abuse) throw new Error('Bing translator session not found');
  bingSession = {
    ig,
    key: abuse[1],
    token: abuse[2],
    ttl: Number(abuse[3]) || 3600000,
    fetchedAt: Date.now(),
  };
  return bingSession;
}

async function requestBing(text, attempt = 0) {
  const session = await getBingSession(attempt > 0);
  const body = new URLSearchParams({
    fromLang: 'auto-detect',
    text,
    to: 'en',
    token: session.token,
    key: session.key,
    tryFetchingGenderDebiasedTranslations: 'true',
  });
  const url = `https://www.bing.com/ttranslatev3?isVertical=1&&IG=${encodeURIComponent(
    session.ig
  )}&IID=translator.${Date.now()}.1`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'User-Agent': BROWSER_UA,
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: BING_PAGE,
    },
    body,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    if (attempt === 0 && (res.status === 401 || res.status === 403 || res.status >= 500)) {
      bingSession = null;
      return requestBing(text, 1);
    }
    throw new Error(`Bing translation HTTP ${res.status}`);
  }
  const data = await res.json().catch(() => null);
  const translated =
    Array.isArray(data) &&
    data[0] &&
    data[0].translations &&
    data[0].translations[0] &&
    data[0].translations[0].text;
  if (!translated) {
    if (attempt === 0) {
      bingSession = null;
      return requestBing(text, 1);
    }
    throw new Error('Empty Bing translation response');
  }
  return String(translated).trim();
}

async function requestMyMemory(text) {
  const url = `${MYMEMORY_ENDPOINT}?q=${encodeURIComponent(text)}&langpair=ru|en`;
  const res = await fetch(url, {
    headers: { 'User-Agent': BROWSER_UA },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`MyMemory translation HTTP ${res.status}`);
  const data = await res.json().catch(() => null);
  const translated = data && data.responseData && data.responseData.translatedText;
  if (!translated || /^(QUERY LENGTH LIMIT|MYMEMORY WARNING|INVALID)/i.test(String(translated))) {
    throw new Error('Empty MyMemory translation response');
  }
  return String(translated).trim();
}

async function requestTranslation(text) {
  const input = String(text || '');
  const errors = [];
  if (Date.now() >= googleBlockedUntil) {
    try {
      return await requestGoogle(input);
    } catch (err) {
      errors.push(err && err.message ? err.message : String(err));
      googleBlockedUntil = Date.now() + PROVIDER_COOLDOWN_MS;
    }
  }
  try {
    return await requestBing(input);
  } catch (err) {
    errors.push(err && err.message ? err.message : String(err));
  }
  try {
    return await requestMyMemory(input);
  } catch (err) {
    errors.push(err && err.message ? err.message : String(err));
  }
  throw new Error(errors.join('; '));
}

async function translateWithCache(text) {
  if (translationCache.has(text)) return translationCache.get(text);
  const translated = await requestTranslation(text);
  if (translationCache.size >= MAX_CACHE_ENTRIES) {
    const first = translationCache.keys().next().value;
    if (first !== undefined) translationCache.delete(first);
  }
  translationCache.set(text, translated);
  return translated;
}

// Fills report.snippetEn for Cyrillic snippets. Cached on each report so
// subsequent scans/requests do not call the translation service again.
async function translateReports(reports, { log = () => {}, concurrency = TRANSLATION_CONCURRENCY } = {}) {
  if (process.env.TRANSLATE_COMMENTS === '0') {
    return { translated: 0, failed: 0, total: 0, disabled: true };
  }
  const bySnippet = new Map();
  for (const report of reports || []) {
    if (!report || report.snippetEn) continue;
    const snippet = String(report.snippet || '').trim();
    if (!snippet || !needsTranslation(snippet)) continue;
    if (!bySnippet.has(snippet)) bySnippet.set(snippet, []);
    bySnippet.get(snippet).push(report);
  }
  const snippets = [...bySnippet.keys()];
  if (!snippets.length) return { translated: 0, failed: 0, total: 0 };

  let next = 0;
  let translated = 0;
  let failed = 0;
  let abort = false;
  const workers = Array.from({ length: Math.min(concurrency, snippets.length) }, async () => {
    while (!abort && next < snippets.length) {
      const snippet = snippets[next];
      next += 1;
      try {
        const result = await translateWithCache(snippet);
        for (const report of bySnippet.get(snippet)) report.snippetEn = result;
        translated += 1;
      } catch (err) {
        failed += 1;
        log(`[translate] ${err && err.message ? err.message : err}`);
        if (/HTTP (?:429|5\d\d)|fetch failed|timeout|aborted|ECONN|ENOTFOUND/i.test(String(err))) {
          abort = true;
        }
      }
    }
  });
  await Promise.all(workers);
  return { translated, failed, total: snippets.length };
}

module.exports = { needsTranslation, requestTranslation, translateReports };
