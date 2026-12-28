'use strict';

const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const CYRILLIC_RE = /[А-Яа-яЁё]/;
const TRANSLATION_CONCURRENCY = 3;

function needsTranslation(text) {
  return CYRILLIC_RE.test(String(text || ''));
}

async function requestTranslation(text) {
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
        const result = await requestTranslation(snippet);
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
