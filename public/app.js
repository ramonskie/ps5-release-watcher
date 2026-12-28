(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);

  const els = {
    statusChip: $('#status-chip'),
    statusText: $('#status-text'),
    refreshBtn: $('#refresh-btn'),
    intervalSelect: $('#interval-select'),
    myFirmwareInput: $('#my-firmware-input'),
    notifyToggle: $('#notify-toggle'),
    autowatchToggle: $('#autowatch-toggle'),
    gameSearch: $('#game-search'),
    searchClear: $('#search-clear'),
    searchHint: $('#search-hint'),
    searchResultsSection: $('#search-results-section'),
    searchCount: $('#search-count'),
    searchMeta: $('#search-meta'),
    searchResults: $('#search-results'),
    followingCount: $('#following-count'),
    followingGrid: $('#following-grid'),
    gameDetailPanel: $('#game-detail-panel'),
    gameDetail: $('#game-detail'),
    changesUnseen: $('#changes-unseen'),
    categoryEvents: $('#category-events'),
    markSeenBtn: $('#mark-seen-btn'),
    footer: $('#footer'),
    toast: $('#toast'),
    qbtBtn: $('#qbittorrent-btn'),
    qbtDot: $('#qbt-dot'),
    qbtModal: $('#qbt-modal'),
    qbtClose: $('#qbt-close'),
    qbtForm: $('#qbt-form'),
    qbtUrl: $('#qbt-url'),
    qbtUsername: $('#qbt-username'),
    qbtPassword: $('#qbt-password'),
    qbtCategory: $('#qbt-category'),
    qbtSavePath: $('#qbt-savepath'),
    qbtStatus: $('#qbt-status'),
    qbtTest: $('#qbt-test'),
    qbtSave: $('#qbt-save'),
  };

  let state = null;
  let lastKey = '';
  let lastRenderAt = 0;
  let toastTimer = null;
  let searchQuery = '';
  const selectedImage = {};

  const hashFromUrl = () => {
    const raw = window.location.hash.replace(/^#/, '');
    if (!raw) return null;
    try {
      return decodeURIComponent(raw);
    } catch (_err) {
      return raw;
    }
  };

  let selectedGameKey = hashFromUrl() || localStorage.getItem('ps5rw.selectedGame') || null;

  const typeLabels = {
    'new-version': 'New version',
    update: 'Update',
    'new-topic': 'New thread',
    'title-change': 'Title change',
    github: 'Upstream',
    firmware: 'Firmware',
    'torrent-update': 'Torrent updated',
  };

  const firmwareStatusLabels = {
    works: 'Works',
    issues: 'Issues',
    question: 'Question',
    mention: 'Mention',
  };

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case '&':
          return '&amp;';
        case '<':
          return '&lt;';
        case '>':
          return '&gt;';
        case '"':
          return '&quot;';
        default:
          return '&#39;';
      }
    });
  }

  function normalizeSearch(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[’'`]/g, "'")
      .replace(/[^a-z0-9а-яё']+/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseDate(value) {
    if (!value) return NaN;
    if (typeof value === 'number') return value;
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value)) {
      return Date.parse(value.replace(' ', 'T'));
    }
    return Date.parse(value);
  }

  function timeAgo(value) {
    const ts = parseDate(value);
    if (!Number.isFinite(ts)) return '—';
    const diff = Math.max(0, Date.now() - ts);
    const min = Math.floor(diff / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return `${min} min ago`;
    const hours = Math.floor(min / 60);
    if (hours < 24) return `${hours} h ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days} d ago`;
    return `${Math.floor(days / 30)} mo ago`;
  }

  function timeUntil(value) {
    const ts = parseDate(value);
    if (!Number.isFinite(ts)) return '—';
    const diff = ts - Date.now();
    if (diff <= 0) return 'now';
    const min = Math.ceil(diff / 60000);
    if (min < 60) return `in ${min} min`;
    const hours = Math.floor(min / 60);
    const rest = min % 60;
    return rest ? `in ${hours} h ${rest} min` : `in ${hours} h`;
  }

  function hashHue(str) {
    let hash = 0;
    for (const ch of String(str)) hash = (hash * 31 + ch.charCodeAt(0)) % 360;
    return hash;
  }

  function initials(title) {
    const words = String(title || '')
      .split(/\s+/)
      .filter((w) => /[A-Za-zА-Яа-я0-9]/.test(w))
      .filter((w) => !/^(the|of|and|a|an|for|to|in|on)$/i.test(w));
    return (words.slice(0, 2).map((w) => w[0]).join('') || 'PS').toUpperCase();
  }

  function pillLabel(event) {
    if (event.source === 'github') return 'Upstream';
    return typeLabels[event.type] || event.type;
  }

  function pillClass(event) {
    if (event.source === 'github') return 'github';
    return event.type;
  }

  function truncate(text, max) {
    const s = String(text || '');
    if (s.length <= max) return s;
    return `${s.slice(0, max - 1).trimEnd()}…`;
  }

  function formatClass(name) {
    return `fmt-${String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')}`;
  }

  function formatChipsHtml(formats, limit = 6) {
    const list = (formats || []).slice(0, limit);
    if (!list.length) return '';
    return list
      .map((f) => {
        const name = typeof f === 'string' ? f : f.name;
        const count = typeof f === 'string' ? 1 : f.count || 1;
        return `<span class="format-chip ${formatClass(name)}">${esc(name)}${
          count > 1 ? ` ×${count}` : ''
        }</span>`;
      })
      .join('');
  }

  function formatBytes(value) {
    const n = Number(value) || 0;
    if (n < 1024) return `${Math.round(n)} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let size = n / 1024;
    let idx = 0;
    while (size >= 1024 && idx < units.length - 1) {
      size /= 1024;
      idx += 1;
    }
    return `${size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[idx]}`;
  }

  function qbtPercent(q) {
    const p = Number(q && q.progress);
    if (!Number.isFinite(p)) return 0;
    return Math.max(0, Math.min(100, Math.round(p * 100)));
  }

  function qbtStatusWord(q) {
    if (!q) return '';
    if (q.status === 'finished') return 'Downloaded';
    if (q.status === 'downloading') return 'Downloading';
    if (q.status === 'paused') return 'Paused';
    if (q.status === 'error') return 'Error';
    return 'In qBittorrent';
  }

  function qbtStatusLabel(q) {
    if (!q) return '';
    if (q.status === 'finished') return 'qBittorrent · Downloaded';
    if (q.status === 'error') return 'qBittorrent · Error';
    return `qBittorrent · ${qbtStatusWord(q)} ${qbtPercent(q)}%`;
  }

  function qbtShortLabel(q) {
    if (!q) return '';
    if (q.status === 'finished') return 'Downloaded';
    if (q.status === 'error') return 'qBittorrent error';
    if (q.status === 'downloading') return `qBittorrent ${qbtPercent(q)}%`;
    if (q.status === 'paused') return `qBittorrent paused ${qbtPercent(q)}%`;
    return 'In qBittorrent';
  }

  function qbtTotalSpeed(q) {
    return ((q && q.torrents) || []).reduce((sum, t) => sum + (Number(t.dlspeed) || 0), 0);
  }

  function qbtTooltip(q) {
    if (!q) return '';
    const lines = [];
    for (const t of q.torrents || []) {
      const bits = [`${qbtStatusWord(t)} ${qbtPercent(t)}%`];
      if (t.size) bits.push(formatBytes(t.size));
      if (t.status === 'downloading' && t.dlspeed > 0) bits.push(`${formatBytes(t.dlspeed)}/s`);
      const displayName =
        t.contentName && t.contentName !== t.name
          ? `${t.name || 'Torrent'} (${t.contentName})`
          : t.name || 'Torrent';
      lines.push(`${displayName} — ${bits.join(' · ')}`);
    }
    return lines.join('\n');
  }

  function qbtPillHtml(q) {
    if (!q) return '';
    const pct = q.status === 'finished' ? 100 : qbtPercent(q);
    const speed = q.status === 'downloading' ? qbtTotalSpeed(q) : 0;
    const label =
      q.status === 'finished'
        ? 'Downloaded in qBittorrent'
        : q.status === 'error'
        ? 'qBittorrent · Error'
        : `${qbtStatusWord(q)} in qBittorrent · ${pct}%${speed > 0 ? ` · ${formatBytes(speed)}/s` : ''}`;
    const bar =
      q.status === 'finished'
        ? ''
        : `<span class="qbt-progress"><span style="width:${pct}%"></span></span>`;
    return `<span class="qbt-pill ${esc(q.status)}" title="${esc(qbtTooltip(q))}">${bar}<span>${esc(label)}</span></span>`;
  }

  function showToast(message, isError = false) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.classList.toggle('error', Boolean(isError));
    els.toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 3600);
  }

  async function apiGet(path) {
    const res = await fetch(path, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  async function apiPost(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    if (data.view) {
      state = data.view;
      lastKey = '';
      render();
    }
    return data;
  }

  function ensureSelectedGame() {
    if (!state || !Array.isArray(state.games)) return null;
    if (selectedGameKey) {
      const existing = state.games.find((g) => g.key === selectedGameKey);
      if (existing) return existing;
    }
    const fallback =
      state.games.find((g) => g.followed) ||
      state.games.find((g) => g.unseenCount > 0) ||
      null;
    selectedGameKey = fallback ? fallback.key : null;
    if (selectedGameKey) {
      localStorage.setItem('ps5rw.selectedGame', selectedGameKey);
    }
    return fallback;
  }

  function selectGame(key, { scroll = true } = {}) {
    if (!key) return;
    selectedGameKey = key;
    localStorage.setItem('ps5rw.selectedGame', key);
    try {
      history.replaceState(null, '', `#${encodeURIComponent(key)}`);
    } catch (_err) {
      // ignore history failures
    }
    if (searchQuery.trim()) {
      searchQuery = '';
      els.gameSearch.value = '';
      els.searchClear.classList.add('hidden');
    }
    lastKey = '';
    render();
    if (scroll) {
      els.gameDetailPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function renderStatus() {
    if (!state) return;
    const meta = state.meta || {};
    els.statusChip.classList.toggle('scanning', Boolean(meta.scanning));
    els.statusChip.classList.toggle('error', !meta.scanning && Boolean(meta.lastError));
    if (meta.scanning) {
      els.statusText.textContent = 'Scanning rutracker…';
    } else if (meta.lastError) {
      els.statusText.textContent = 'Last scan had an issue';
      els.statusChip.title = meta.lastError;
    } else if (!meta.lastScanAt) {
      els.statusText.textContent = 'Waiting for first scan…';
      els.statusChip.title = '';
    } else {
      els.statusText.textContent = `Scanned ${timeAgo(meta.lastScanAt)} · next ${timeUntil(meta.nextScanAt)}`;
      els.statusChip.title = `Last scan took ${((meta.lastScanDurationMs || 0) / 1000).toFixed(1)} s`;
    }
    els.refreshBtn.classList.toggle('scanning', Boolean(meta.scanning));
    els.refreshBtn.disabled = Boolean(meta.scanning);
    els.refreshBtn.innerHTML = meta.scanning
      ? '<span class="refresh-icon">↻</span> Scanning…'
      : '<span class="refresh-icon">↻</span> Refresh now';

    const totalUnseen = (state.stats && state.stats.unseen) || 0;
    els.markSeenBtn.textContent = totalUnseen ? `Mark all seen (${totalUnseen})` : 'All seen';
    els.markSeenBtn.disabled = !totalUnseen;
    els.changesUnseen.textContent = `${totalUnseen} new`;
  }

  function searchGames() {
    if (!state || !Array.isArray(state.games)) return [];
    const query = normalizeSearch(searchQuery);
    if (!query) return [];
    const tokens = query.split(' ').filter(Boolean);
    const normalizedNames = new Map();
    const results = state.games.filter((game) => {
      const nameNorm = normalizeSearch(game.name);
      const hay = `${nameNorm} ${game.key} ${(game.formats || [])
        .map((f) => normalizeSearch(f.name))
        .join(' ')} ${game.threads
        .map((t) => normalizeSearch(t.title || ''))
        .join(' ')} ${game.threads
        .flatMap((t) =>
          (t.firmwareReports || []).flatMap((r) => [
            normalizeSearch(r.version),
            normalizeSearch(r.snippetEn || ''),
          ])
        )
        .join(' ')}`;
      normalizedNames.set(game.key, nameNorm);
      return tokens.every((token) => hay.includes(token));
    });
    results.sort((a, b) => {
      const an = normalizedNames.get(a.key) || '';
      const bn = normalizedNames.get(b.key) || '';
      const score = (g, n) =>
        (g.followed ? 1000 : 0) +
        (g.unseenCount ? 120 : 0) +
        (n === query || n.startsWith(query) ? 80 : n.includes(query) ? 40 : 0) +
        Math.min(g.threadCount, 10);
      return score(b, bn) - score(a, an) || a.name.localeCompare(b.name);
    });
    return results;
  }

  function renderGameCard(game, variant) {
    const isResult = variant === 'result';
    const selected = game.key === selectedGameKey;
    const versions = (game.titleVersions || []).slice(0, isResult ? 4 : 4);
    const versionHtml = versions.length
      ? versions.map((v) => `<span class="version-tag">v${esc(v)}</span>`).join('')
      : '';
    const unseenBadge = game.unseenCount
      ? `<span class="game-card-unseen">● ${game.unseenCount} new</span>`
      : '';
    const followedBadge = game.followed ? '<span class="game-card-followed">Following</span>' : '';
    const qbtBadge = game.qbittorrent
      ? `<span class="game-card-qbt ${esc(game.qbittorrent.status)}" title="${esc(qbtTooltip(game.qbittorrent))}">${esc(qbtShortLabel(game.qbittorrent))}</span>`
      : '';
    const hasUpdatedTorrent = (game.threads || []).some(
      (t) => t.torrentUpdatedAt && !t.qbittorrent
    );
    const updatedBadge = hasUpdatedTorrent
      ? '<span class="game-card-updated" title="The torrent in a post was updated — add the new torrent to qBittorrent">Torrent updated</span>'
      : '';
    const formatsHtml = formatChipsHtml(game.formats, 6);
    const sub = game.latestUnseen
      ? `${game.latestUnseen.summary || game.latestUnseen.title} · ${timeAgo(game.latestUnseen.at)}`
      : game.followed
      ? 'No new changes detected'
      : 'Not followed yet';
    const prefix = isResult ? 'game-result' : 'game-card';
    const cover = !isResult
      ? game.coverImage ||
        (game.threads || [])
          .flatMap((t) => t.images || [])
          .map((img) => img.path)
          .find(Boolean) ||
        null
      : null;
    const coverStyle = cover ? ` style="background-image:url('${esc(cover)}')"` : '';
    return `
      <button type="button" class="${prefix} ${selected ? 'active' : ''} ${game.unseenCount ? 'has-new' : ''} ${cover ? 'has-cover' : ''}" data-select-game="${esc(game.key)}"${coverStyle}>
        <div class="${prefix}-top">
          <span class="${prefix}-name">${esc(game.name)}</span>
          <span style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end">${followedBadge}${qbtBadge}${updatedBadge}${unseenBadge}</span>
        </div>
        <div class="${prefix}-meta">
          <span>${game.threadCount} thread${game.threadCount === 1 ? '' : 's'}</span>
          ${game.trackedCount ? `<span>${game.trackedCount} tracked</span>` : ''}
          <span>${game.titleVersions && game.titleVersions.length ? `${game.titleVersions.length} version${game.titleVersions.length === 1 ? '' : 's'}` : 'no version tag'}</span>
        </div>
        <div class="${prefix}-formats">${formatsHtml}</div>
        <div class="${prefix}-versions">${versionHtml}</div>
        <div class="${prefix}-sub">${esc(sub)}</div>
      </button>`;
  }

  function renderSearch() {
    if (!state) return;
    const totalGames = (state.stats && state.stats.games) || 0;
    const totalThreads = (state.stats && state.stats.threads) || 0;
    if (!searchQuery.trim()) {
      els.searchResultsSection.classList.add('hidden');
      els.searchResults.innerHTML = '';
      els.searchHint.innerHTML = `<strong>${totalGames}</strong> games · <strong>${totalThreads}</strong> threads indexed from the PS5 category — search a game (or try a format like <strong>fpkg</strong>, <strong>exFAT</strong>, <strong>folder</strong>, or a firmware like <strong>13.60</strong>) to see all matching threads and versions.`;
      return;
    }
    const results = searchGames();
    const shown = results.slice(0, 60);
    els.searchResultsSection.classList.remove('hidden');
    els.searchCount.textContent = `${results.length} game${results.length === 1 ? '' : 's'}`;
    els.searchMeta.textContent = results.length > shown.length ? `Showing first ${shown.length}` : '';
    els.searchHint.innerHTML = `Searching for “<strong>${esc(truncate(searchQuery.trim(), 60))}</strong>” — press <strong>Esc</strong> to clear.`;
    if (!results.length) {
      els.searchResults.innerHTML = `<div class="empty-state" style="grid-column:1/-1">No PS5 games matched “${esc(searchQuery.trim())}”. Try a shorter title or an alternate name.</div>`;
      return;
    }
    els.searchResults.innerHTML = shown.map((game) => renderGameCard(game, 'result')).join('');
  }

  function renderFollowing() {
    if (!state) return;
    const followed = (state.games || []).filter((g) => g.followed);
    els.followingCount.textContent = String(followed.length);
    if (!followed.length) {
      els.followingGrid.innerHTML = `<div class="empty-state following-empty">No games followed yet. Search for a game above and press <strong>Track this game</strong> to follow all of its threads, versions and new releases.</div>`;
      return;
    }
    els.followingGrid.innerHTML = followed.map((game) => renderGameCard(game, 'card')).join('');
  }

  function normalizeFirmware(value) {
    const m = String(value || '')
      .trim()
      .toLowerCase()
      .replace(',', '.')
      .match(/^(\d{1,2})\.(\d{1,2}|xx)$/);
    if (!m) return null;
    if (m[2] === 'xx') return `${Number(m[1])}.xx`;
    return `${Number(m[1])}.${m[2].length === 1 ? `${m[2]}0` : m[2]}`;
  }

  function firmwareMatches(myFirmware, version) {
    const a = normalizeFirmware(myFirmware);
    const b = normalizeFirmware(version);
    if (!a || !b) return false;
    const [majorA, minorA] = a.split('.');
    const [majorB, minorB] = b.split('.');
    if (majorA !== majorB) return false;
    return minorA === 'xx' || minorB === 'xx' || a === b;
  }

  function firmwareCountLabel(status, count) {
    const word =
      status === 'works'
        ? 'work'
        : status === 'issues'
        ? 'issue'
        : status === 'question'
        ? 'question'
        : 'mention';
    return `${count} ${word}${count === 1 ? '' : 's'}`;
  }

  function renderFirmwarePanel(thread) {
    const reports = (thread.firmwareReports || []).filter((r) => r && r.version);
    if (!reports.length) return '';
    const myFirmware = normalizeFirmware(state && state.config && state.config.myFirmware) || '';
    const groups = new Map();
    for (const report of reports) {
      if (!groups.has(report.version)) groups.set(report.version, []);
      groups.get(report.version).push(report);
    }
    const versionList = [...groups.entries()].sort((a, b) => {
      const fa = normalizeFirmware(a[0]) || '';
      const fb = normalizeFirmware(b[0]) || '';
      const [majorA, minorA] = fa.split('.');
      const [majorB, minorB] = fb.split('.');
      const majorDiff = Number(majorB || 0) - Number(majorA || 0);
      if (majorDiff) return majorDiff;
      const minorValue = (value) => (value === 'xx' || !value ? -1 : Number(value));
      const minorDiff = minorValue(minorB) - minorValue(minorA);
      if (minorDiff) return minorDiff;
      return String(b[0]).localeCompare(String(a[0]));
    });
    const mineReports = myFirmware
      ? reports.filter((r) => firmwareMatches(myFirmware, r.version))
      : [];
    const mineCounts = { works: 0, issues: 0, question: 0, mention: 0 };
    for (const r of mineReports) {
      if (mineCounts[r.status] !== undefined) mineCounts[r.status] += 1;
    }
    const mineSummary = mineReports.length
      ? `<span class="fw-mine-summary">Your FW <strong>${esc(myFirmware)}</strong>: ${
          mineCounts.works
            ? `<span class="fw-stat works">${firmwareCountLabel('works', mineCounts.works)}</span>`
            : ''
        }${
          mineCounts.issues
            ? `<span class="fw-stat issues">${firmwareCountLabel('issues', mineCounts.issues)}</span>`
            : ''
        }${
          mineCounts.question
            ? `<span class="fw-stat question">${firmwareCountLabel('question', mineCounts.question)}</span>`
            : ''
        }${
          mineCounts.mention
            ? `<span class="fw-stat mention">${firmwareCountLabel('mention', mineCounts.mention)}</span>`
            : ''
        }</span>`
      : `<span class="fw-hint">Set <strong>My FW</strong> in the topbar to highlight reports for your firmware.</span>`;

    const html = versionList
      .map(([version, list], idx) => {
        const isMine = Boolean(myFirmware && firmwareMatches(myFirmware, version));
        const counts = { works: 0, issues: 0, question: 0, mention: 0 };
        for (const r of list) {
          if (counts[r.status] !== undefined) counts[r.status] += 1;
        }
        const sorted = list.slice().sort((a, b) => Number(b.postId) - Number(a.postId));
        const open = isMine || (!myFirmware && idx === 0);
        const countHtml = ['works', 'issues', 'question', 'mention']
          .filter((key) => counts[key])
          .map(
            (key) =>
              `<span class="fw-count ${key}">${firmwareCountLabel(key, counts[key])}</span>`
          )
          .join('');
        const reportsHtml = sorted
          .slice(0, 6)
          .map((r) => {
            const hasTranslation = Boolean(r.snippetEn && r.snippetEn !== r.snippet);
            const displaySnippet = hasTranslation ? r.snippetEn : r.snippet || '';
            return `
              <div class="fw-report ${esc(r.status)}">
                <span class="fw-status ${esc(r.status)}">${esc(firmwareStatusLabels[r.status] || r.status)}</span>
                <div class="fw-report-main">
                  <div class="fw-snippet">${esc(displaySnippet)}</div>
                  ${
                    hasTranslation
                      ? `<details class="fw-original"><summary>Original (RU)</summary><div class="fw-original-text">${esc(r.snippet || '')}</div></details>`
                      : ''
                  }
                </div>
                <a class="fw-date" href="${esc(r.url)}" target="_blank" rel="noreferrer" title="Open comment on RuTracker">${esc(r.date || 'Open')} ↗</a>
              </div>`;
          })
          .join('');
        const more =
          sorted.length > 6
            ? `<div class="fw-more">+ ${sorted.length - 6} earlier mention${sorted.length - 6 === 1 ? '' : 's'} — open the thread for all comments</div>`
            : '';
        return `
          <details class="fw-group ${isMine ? 'mine' : ''}" ${open ? 'open' : ''}>
            <summary class="fw-summary">
              <span class="fw-version">${esc(version)}</span>
              ${isMine ? '<span class="fw-mine-tag">your FW</span>' : ''}
              <span class="fw-counts">${countHtml}</span>
              <span class="fw-total">${list.length} report${list.length === 1 ? '' : 's'}</span>
            </summary>
            <div class="fw-reports">${reportsHtml}${more}</div>
          </details>`;
      })
      .join('');

    const translatedCount = reports.filter((r) => r.snippetEn).length;
    return `
      <section class="fw-panel" aria-label="Firmware reports">
        <div class="fw-head">
          <div class="fw-title">
            <strong>Firmware reports</strong>
            <span class="fw-note">from ${reports.length} comment mention${reports.length === 1 ? '' : 's'}${
              translatedCount ? ' · translated from Russian' : ''
            }</span>
          </div>
          ${mineSummary}
        </div>
        ${html}
      </section>`;
  }

  function renderThreadBanner(thread) {
    const hue = hashHue(thread.id);
    if (thread.pending) {
      const chips = (thread.variant || '')
        .split(/\s*\/\s*/)
        .filter(Boolean)
        .map((tag) => `<span class="variant-chip">${esc(tag)}</span>`)
        .join('');
      return `
        <div class="thread-stack">
          <article class="banner skeleton-card" style="--hue:${hue}">
            <div class="banner-content">
              <div class="spinner"></div>
              <div style="font-weight:700;font-size:16px;margin-top:6px">${esc(thread.gameTitle || 'Checking thread…')}</div>
              <div style="color:var(--muted);font-size:12.5px">Checking thread ${esc(thread.id)}…</div>
              ${chips ? `<div class="variant-chips" style="justify-content:center">${chips}</div>` : ''}
            </div>
          </article>
        </div>`;
    }

    const images = thread.images || [];
    let imgIndex = Number.isInteger(selectedImage[thread.id]) ? selectedImage[thread.id] : 0;
    if (imgIndex >= images.length) imgIndex = 0;
    const hasImage = images.length > 0;
    const bgStyle = hasImage ? `style="background-image:url('${esc(images[imgIndex].path)}')"` : '';
    const latest = thread.latestUnseen;
    const isNew = Boolean(latest);
    const v = thread.versions || {};
    const titleVersions = thread.titleVersions || [];

    let versionHtml = '';
    if (latest && latest.source !== 'github' && latest.type === 'new-version' && (latest.from || latest.to)) {
      versionHtml = `
        <span class="version-label">${esc(latest.label || 'Version')}</span>
        <span class="v-old">${esc(latest.from || '—')}</span>
        <span class="v-arrow">→</span>
        <span class="v-new">${esc(latest.to || '—')}</span>`;
    } else if (v.loaderName && v.loaderVersion) {
      versionHtml = `
        <span class="version-label">${esc(v.loaderName)}</span>
        <span class="v-current">${esc(v.loaderVersion)}</span>`;
      if (v.gameVersion) {
        versionHtml += `<span class="badge ghost">Game ${esc(v.gameVersion)}</span>`;
      }
    } else if (v.gameVersion) {
      versionHtml = `
        <span class="version-label">Game version</span>
        <span class="v-current">${esc(v.gameVersion)}</span>`;
    } else if (titleVersions.length) {
      versionHtml = `
        <span class="version-label">Thread version</span>
        <span class="v-current">${esc(titleVersions.join(' / '))}</span>`;
    } else if (thread.displayVersion) {
      versionHtml = `
        <span class="version-label">Version</span>
        <span class="v-current">${esc(thread.displayVersion)}</span>`;
    } else {
      versionHtml = '<span class="version-label">Version</span><span class="v-current">—</span>';
    }

    const newBadge = isNew
      ? `<span class="badge new">● ${
          latest.type === 'new-topic'
            ? 'New thread'
            : latest.source === 'github'
            ? 'Upstream update'
            : latest.type === 'new-version'
            ? 'New version'
            : latest.type === 'update'
            ? 'New update'
            : 'Updated'
        }</span>`
      : '';
    const extraUnseen =
      thread.unseenCount > 1 ? `<span class="badge ghost">+${thread.unseenCount - 1} more</span>` : '';
    const trackedBadge = thread.tracked ? '<span class="badge ghost">Tracked</span>' : '';
    const torrentUpdated = Boolean(thread.torrentUpdatedAt && !thread.qbittorrent);
    const updatedBadge = torrentUpdated
      ? '<span class="badge torrent-updated" title="The magnet hash changed — the torrent in this post was updated">Torrent updated</span>'
      : '';

    const variantTags = (thread.variant || '')
      .split(/\s*\/\s*/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 9);
    const variantHtml = variantTags.length
      ? `<div class="variant-chips">${variantTags
          .map((tag) => `<span class="variant-chip">${esc(tag)}</span>`)
          .join('')}</div>`
      : '';

    const sub = latest && latest.summary
      ? latest.summary
      : thread.latestUpdate
      ? `Update log ${thread.latestUpdate.date}: ${thread.latestUpdate.summary}`
      : thread.tracked
      ? 'Deep-checked for post edits, update-log entries and version changes'
      : 'Not followed — track this game to deep-check this thread for edits and new versions';

    const metaBits = [];
    if (thread.editStamp) metaBits.push(`<span>Edited ${esc(thread.editStamp)}</span>`);
    if (thread.lastCheckedAt) metaBits.push(`<span>Checked ${timeAgo(thread.lastCheckedAt)}</span>`);
    if (thread.lastPostAt) {
      metaBits.push(
        `<span>Last post ${timeAgo(thread.lastPostAt)}${thread.replies != null ? ` · ${thread.replies} replies` : ''}</span>`
      );
    }
    if (thread.lastError) {
      metaBits.push(`<span class="meta-error" title="${esc(thread.lastError)}">Check issue</span>`);
    }
    if (torrentUpdated) {
      const fromHash = thread.torrentPreviousHash
        ? `${thread.torrentPreviousHash.slice(0, 8)}…`
        : 'unknown';
      const toHash = thread.torrentHash ? `${thread.torrentHash.slice(0, 8)}…` : 'unknown';
      metaBits.push(
        `<span class="meta-torrent-updated" title="Magnet hash changed from ${esc(fromHash)} to ${esc(toHash)}">Torrent hash changed ${esc(fromHash)} → ${esc(toHash)} — add the updated torrent to qBittorrent (${timeAgo(thread.torrentUpdatedAt)})</span>`
      );
    }

    const thumbs =
      images.length > 1
        ? `<div class="thumbs">${images
            .map(
              (img, idx) =>
                `<button type="button" class="thumb ${idx === imgIndex ? 'active' : ''}" data-thumb-topic="${esc(thread.id)}" data-thumb-index="${idx}" style="background-image:url('${esc(img.path)}')" title="Show image ${idx + 1}" aria-label="Show image ${idx + 1}"></button>`
            )
            .join('')}</div>`
        : '';

    return `
      <div class="thread-stack">
        <article class="banner ${isNew ? 'is-new' : ''} ${hasImage ? '' : 'no-image'}" style="--hue:${hue}">
          ${hasImage ? `<div class="banner-bg" ${bgStyle}></div>` : `<div class="banner-watermark">${esc(initials(thread.gameTitle))}</div>`}
          <div class="banner-shade"></div>
          <div class="banner-content">
            <div class="banner-top">
              <span class="badge ps5">PS5</span>
              ${newBadge}
              ${updatedBadge}
              ${extraUnseen}
              ${trackedBadge}
            </div>
            <div class="banner-main">
              <h2 class="banner-title" title="${esc(thread.gameTitle || 'Untitled release')}">${esc(thread.gameTitle || 'Untitled release')}</h2>
              ${variantHtml}
              <div class="version-line">${versionHtml}</div>
              ${sub ? `<p class="banner-sub">${esc(sub)}</p>` : ''}
              <div class="banner-meta">${metaBits.join('')}</div>
            </div>
            <div class="banner-actions">
              <a class="btn btn-primary" href="${esc(thread.url)}" target="_blank" rel="noreferrer" data-open-thread="${esc(thread.id)}">Open thread ↗</a>
              ${
                thread.qbittorrent
                  ? qbtPillHtml(thread.qbittorrent)
                  : `<button type="button" class="btn ${torrentUpdated ? 'btn-primary' : 'btn-ghost'} qbt-add-btn ${torrentUpdated ? 'updated' : ''}" data-qbt-topic="${esc(thread.id)}" title="${
                      torrentUpdated
                        ? 'The torrent in this post was updated — fetch its new magnet link and add it to qBittorrent'
                        : "Fetch this thread's magnet link and add it to qBittorrent (manual action only)"
                    }">${torrentUpdated ? 'Add updated torrent to qBittorrent' : 'Add to qBittorrent'}</button>`
              }
              ${thumbs}
            </div>
          </div>
        </article>
        ${renderFirmwarePanel(thread)}
      </div>`;
  }

  function renderGameDetail() {
    if (!state) return;
    const game = ensureSelectedGame();
    if (!game) {
      els.gameDetail.innerHTML = `
        <div class="game-detail-empty">
          <strong>Search for a PS5 game</strong>
          Type a game name above to see all rutracker threads for that game, their versions, and which ones were updated or newly opened.
        </div>`;
      return;
    }
    const actionButtons = [];
    if (game.unseenCount) {
      actionButtons.push(
        `<button type="button" class="btn btn-ghost" data-mark-game-seen="${esc(game.key)}">Mark seen (${game.unseenCount})</button>`
      );
    }
    if (game.followed) {
      actionButtons.push(
        `<button type="button" class="btn btn-ghost" data-unfollow-game="${esc(game.key)}">Untrack game</button>`
      );
    } else {
      actionButtons.push(
        `<button type="button" class="btn btn-primary" data-follow-game="${esc(game.key)}">+ Track this game</button>`
      );
    }
    const hint = game.followed
      ? ''
      : `<div class="track-hint">Track this game to deep-check every thread for post edits, update-log changes and new versions, fetch game screenshots, and get notified when a new thread opens for this game.</div>`;
    const hasUpdatedTorrent = (game.threads || []).some(
      (t) => t.torrentUpdatedAt && !t.qbittorrent
    );

    els.gameDetail.innerHTML = `
      <div class="game-head">
        <div>
          <div class="eyebrow">PS5 game</div>
          <h2 class="game-detail-title">${esc(game.name)}</h2>
          <div class="game-detail-meta">
            <span>${game.threadCount} thread${game.threadCount === 1 ? '' : 's'} in PS5 category</span>
            <span>${game.trackedCount} tracked</span>
            ${game.followed ? '<span class="game-card-followed">Following</span>' : ''}
            ${
              game.qbittorrent
                ? `<span class="qbt-detail-chip ${esc(game.qbittorrent.status)}" title="${esc(qbtTooltip(game.qbittorrent))}">${esc(qbtStatusLabel(game.qbittorrent))}${
                    game.qbittorrent.count > 1 ? ` · ${game.qbittorrent.count} torrents` : ''
                  }</span>`
                : ''
            }
            ${
              hasUpdatedTorrent
                ? '<span class="qbt-detail-chip updated" title="The torrent in a post was updated — add the updated torrent to qBittorrent">Torrent updated — re-add to qBittorrent</span>'
                : ''
            }
            ${game.unseenCount ? `<span class="game-card-unseen">● ${game.unseenCount} new</span>` : ''}
          </div>
          ${game.formats && game.formats.length ? `<div class="game-detail-formats">${formatChipsHtml(game.formats, 8)}</div>` : ''}
        </div>
        <div class="game-head-actions">${actionButtons.join('')}</div>
      </div>
      ${hint}
      <div class="banner-grid">${game.threads.map(renderThreadBanner).join('')}</div>`;
  }

  function renderEvents() {
    if (!state) return;
    const events = (state.events || []).slice(0, 12);
    if (!events.length) {
      els.categoryEvents.innerHTML =
        '<div class="empty-state" style="grid-column:1/-1">No changes recorded yet. New threads for followed games, title/version changes, and thread edits will appear here.</div>';
      return;
    }
    els.categoryEvents.innerHTML = events
      .map((event) => {
        const title = esc(event.gameTitle || event.title || 'Release');
        const shortTransition =
          event.type !== 'firmware' &&
          (event.from || event.to) &&
          String(event.from || '').length <= 36 &&
          String(event.to || '').length <= 36;
        const transition = shortTransition
          ? `<span class="version-transition"><span class="from">${esc(event.from || '—')}</span><span class="arrow">→</span><span class="to">${esc(event.to || '—')}</span></span>`
          : '';
        const viewGameBtn =
          event.gameKey && state.games.some((g) => g.key === event.gameKey)
            ? `<button type="button" class="mini-btn" data-select-game="${esc(event.gameKey)}">View game</button>`
            : '';
        return `
          <article class="event-card ${event.seen ? '' : 'unseen'}">
            <span class="event-dot"></span>
            <div class="event-body">
              <div class="event-title"><a href="${esc(event.url || '#')}" target="_blank" rel="noreferrer">${title}</a></div>
              <div class="event-summary">${esc(event.summary || '')}</div>
              <div class="event-footer">
                <span class="type-pill ${esc(pillClass(event))}">${esc(pillLabel(event))}</span>
                ${transition}
                <span class="event-time">${timeAgo(event.at)}</span>
                ${viewGameBtn}
              </div>
            </div>
          </article>`;
      })
      .join('');
  }

  function renderFooter() {
    if (!state) return;
    const meta = state.meta || {};
    const bits = ['<span>Local dashboard · data stays on this machine</span>'];
    if (meta.lastScanAt) {
      bits.push(
        `<span>Last scan ${esc(new Date(meta.lastScanAt).toLocaleString())}${
          meta.lastScanDurationMs ? ` · ${(meta.lastScanDurationMs / 1000).toFixed(1)} s` : ''
        }</span>`
      );
    }
    if (meta.lastError) bits.push(`<span class="footer-error">${esc(meta.lastError)}</span>`);
    els.footer.innerHTML = bits.join('');
  }

  function renderQbtIndicator() {
    const qb = (state && state.qbittorrent) || {};
    if (els.qbtDot) els.qbtDot.classList.toggle('configured', Boolean(qb.configured));
    if (els.qbtBtn) {
      els.qbtBtn.title = qb.configured
        ? `qBittorrent configured (${qb.url})${
            qb.statusError ? ` — status check failed: ${qb.statusError}` : ''
          } — click to edit`
        : 'Configure qBittorrent WebUI';
    }
  }

  function setQbtStatus(message, isError = false) {
    if (!els.qbtStatus) return;
    els.qbtStatus.textContent = message || '';
    els.qbtStatus.classList.toggle('error', Boolean(isError));
    els.qbtStatus.classList.toggle('ok', Boolean(message) && !isError);
  }

  function openQbtModal() {
    if (!state) return;
    const qb = state.qbittorrent || {};
    els.qbtUrl.value = qb.url || '';
    els.qbtUsername.value = qb.username || '';
    els.qbtPassword.value = '';
    els.qbtPassword.placeholder = qb.hasPassword ? 'saved — type to change' : 'password';
    els.qbtCategory.value = qb.category || '';
    els.qbtSavePath.value = qb.savePath || '';
    if (qb.configured) {
      if (qb.statusError) {
        setQbtStatus(
          `Configured for ${qb.url}, but the last status check failed: ${qb.statusError}`,
          true
        );
      } else if (qb.statusCheckedAt) {
        setQbtStatus(
          `Configured for ${qb.url}. Last checked ${timeAgo(qb.statusCheckedAt)} · ${
            qb.torrentCount || 0
          } torrent${qb.torrentCount === 1 ? '' : 's'} in qBittorrent.`
        );
      } else {
        setQbtStatus(`Configured for ${qb.url}. Click Test connection to verify.`);
      }
    } else {
      setQbtStatus('Not configured yet — enter your qBittorrent WebUI URL and credentials.');
    }
    els.qbtModal.classList.remove('hidden');
    setTimeout(() => els.qbtUrl.focus(), 50);
  }

  function closeQbtModal() {
    els.qbtModal.classList.add('hidden');
  }

  function qbtFormPayload() {
    const payload = {
      url: els.qbtUrl.value.trim(),
      username: els.qbtUsername.value.trim(),
      category: els.qbtCategory.value.trim(),
      savePath: els.qbtSavePath.value.trim(),
    };
    if (els.qbtPassword.value) payload.password = els.qbtPassword.value;
    return payload;
  }

  function intervalLabel(minutes) {
    const n = Number(minutes) || 1440;
    if (n === 60) return 'Every hour';
    if (n === 1440) return 'Daily';
    if (n === 2880) return 'Every 2 days';
    if (n === 10080) return 'Weekly';
    if (n % 1440 === 0) return `Every ${n / 1440} days`;
    if (n % 60 === 0) return `Every ${n / 60} h`;
    return `Every ${n} min`;
  }

  function renderIntervalControl() {
    if (!els.intervalSelect || !state || !state.config) return;
    const minutes = Number(state.config.intervalMinutes) || 1440;
    const value = String(minutes);
    if (![...els.intervalSelect.options].some((o) => o.value === value)) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = intervalLabel(minutes);
      els.intervalSelect.appendChild(option);
    }
    els.intervalSelect.value = value;
  }

  function renderFirmwareControl() {
    if (!els.myFirmwareInput || !state || !state.config) return;
    if (document.activeElement !== els.myFirmwareInput) {
      els.myFirmwareInput.value = state.config.myFirmware || '';
    }
  }

  function render() {
    if (!state) return;
    renderStatus();
    renderIntervalControl();
    renderFirmwareControl();
    renderQbtIndicator();
    renderSearch();
    renderFollowing();
    renderGameDetail();
    renderEvents();
    renderFooter();
    if (els.notifyToggle) els.notifyToggle.checked = Boolean(state.config && state.config.notifications);
    if (els.autowatchToggle) els.autowatchToggle.checked = Boolean(state.config && state.config.autoWatch);
  }

  async function fetchState(force = false) {
    try {
      const data = await apiGet('/api/state');
      const key = JSON.stringify(data, (k, v) => (k === 'now' ? undefined : v));
      state = data;
      if (force || key !== lastKey || Date.now() - lastRenderAt > 25000) {
        lastKey = key;
        lastRenderAt = Date.now();
        render();
      }
    } catch (_err) {
      els.statusChip.classList.add('error');
      els.statusText.textContent = 'Cannot reach local server';
    }
  }

  document.addEventListener('click', async (ev) => {
    const thumb = ev.target.closest('[data-thumb-topic]');
    if (thumb) {
      selectedImage[thumb.getAttribute('data-thumb-topic')] =
        Number(thumb.getAttribute('data-thumb-index')) || 0;
      renderGameDetail();
      return;
    }

    const selectBtn = ev.target.closest('[data-select-game]');
    if (selectBtn) {
      selectGame(selectBtn.getAttribute('data-select-game'), { scroll: true });
      return;
    }

    const followBtn = ev.target.closest('[data-follow-game]');
    if (followBtn) {
      const key = followBtn.getAttribute('data-follow-game');
      followBtn.disabled = true;
      try {
        await apiPost('/api/follow', { key });
        showToast('Tracking this game — deep-checking its threads…');
        fetchState(true);
      } catch (err) {
        showToast(err.message, true);
        followBtn.disabled = false;
      }
      return;
    }

    const unfollowBtn = ev.target.closest('[data-unfollow-game]');
    if (unfollowBtn) {
      const key = unfollowBtn.getAttribute('data-unfollow-game');
      unfollowBtn.disabled = true;
      try {
        await apiPost('/api/unfollow', { key });
        showToast('Game untracked');
        fetchState(true);
      } catch (err) {
        showToast(err.message, true);
        unfollowBtn.disabled = false;
      }
      return;
    }

    const markGameBtn = ev.target.closest('[data-mark-game-seen]');
    if (markGameBtn) {
      const gameKey = markGameBtn.getAttribute('data-mark-game-seen');
      try {
        await apiPost('/api/seen', { gameKey });
        fetchState(true);
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    const qbtAdd = ev.target.closest('[data-qbt-topic]');
    if (qbtAdd) {
      const topicId = qbtAdd.getAttribute('data-qbt-topic');
      const qb = (state && state.qbittorrent) || {};
      if (!qb.configured) {
        openQbtModal();
        showToast('Configure qBittorrent first', true);
        return;
      }
      if (qbtAdd.disabled) return;
      const label = qbtAdd.textContent;
      qbtAdd.disabled = true;
      qbtAdd.textContent = 'Adding to qBittorrent…';
      try {
        const result = await apiPost('/api/qbittorrent/add', { topicId });
        showToast(result.message || 'Magnet link added to qBittorrent');
        fetchState(true);
      } catch (err) {
        showToast(err.message, true);
        if (document.body.contains(qbtAdd)) {
          qbtAdd.disabled = false;
          qbtAdd.textContent = label;
        }
      }
      return;
    }

    const openThread = ev.target.closest('[data-open-thread]');
    if (openThread) {
      const topicId = openThread.getAttribute('data-open-thread');
      apiPost('/api/seen', { topicId }).then(() => fetchState(true)).catch(() => {});
    }
  });

  if (els.qbtBtn) {
    els.qbtBtn.addEventListener('click', openQbtModal);
  }
  if (els.qbtClose) {
    els.qbtClose.addEventListener('click', closeQbtModal);
  }
  if (els.qbtModal) {
    els.qbtModal.addEventListener('click', (ev) => {
      if (ev.target === els.qbtModal) closeQbtModal();
    });
  }
  if (els.qbtForm) {
    els.qbtForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const label = els.qbtSave.textContent;
      els.qbtSave.disabled = true;
      els.qbtSave.textContent = 'Saving…';
      try {
        await apiPost('/api/qbittorrent/config', qbtFormPayload());
        showToast('qBittorrent settings saved');
        closeQbtModal();
      } catch (err) {
        setQbtStatus(err.message, true);
        showToast(err.message, true);
      } finally {
        els.qbtSave.disabled = false;
        els.qbtSave.textContent = label;
      }
    });
  }
  if (els.qbtTest) {
    els.qbtTest.addEventListener('click', async () => {
      const label = els.qbtTest.textContent;
      els.qbtTest.disabled = true;
      els.qbtTest.textContent = 'Testing…';
      setQbtStatus('Connecting to qBittorrent…');
      try {
        const result = await apiPost('/api/qbittorrent/test', qbtFormPayload());
        setQbtStatus(
          `Connected — qBittorrent ${result.version || 'OK'}${
            result.webApiVersion ? ` (WebAPI ${result.webApiVersion})` : ''
          }`
        );
      } catch (err) {
        setQbtStatus(err.message, true);
      } finally {
        els.qbtTest.disabled = false;
        els.qbtTest.textContent = label;
      }
    });
  }
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && els.qbtModal && !els.qbtModal.classList.contains('hidden')) {
      closeQbtModal();
    }
  });

  els.gameSearch.addEventListener('input', () => {
    searchQuery = els.gameSearch.value;
    els.searchClear.classList.toggle('hidden', !searchQuery);
    renderSearch();
  });

  els.gameSearch.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      els.gameSearch.value = '';
      searchQuery = '';
      els.searchClear.classList.add('hidden');
      renderSearch();
    } else if (ev.key === 'Enter') {
      const results = searchGames();
      if (results.length) {
        ev.preventDefault();
        selectGame(results[0].key, { scroll: true });
      }
    }
  });

  els.searchClear.addEventListener('click', () => {
    els.gameSearch.value = '';
    searchQuery = '';
    els.searchClear.classList.add('hidden');
    renderSearch();
    els.gameSearch.focus();
  });

  els.refreshBtn.addEventListener('click', async () => {
    try {
      await apiPost('/api/refresh');
      showToast('Scan queued');
      fetchState(true);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  els.markSeenBtn.addEventListener('click', async () => {
    try {
      await apiPost('/api/seen', { all: true });
      fetchState(true);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  els.intervalSelect.addEventListener('change', async () => {
    const minutes = Number(els.intervalSelect.value);
    try {
      await apiPost('/api/config', { intervalMinutes: minutes });
      showToast(`Scan interval set to ${intervalLabel(minutes).toLowerCase()}`);
      fetchState(true);
    } catch (err) {
      showToast(err.message, true);
      renderIntervalControl();
    }
  });

  if (els.myFirmwareInput) {
    els.myFirmwareInput.addEventListener('change', async () => {
      const raw = els.myFirmwareInput.value.trim();
      try {
        await apiPost('/api/config', { myFirmware: raw });
        const saved = state && state.config ? state.config.myFirmware : '';
        showToast(saved ? `My firmware set to ${saved}` : 'Firmware filter cleared');
        renderFirmwareControl();
        fetchState(true);
      } catch (err) {
        showToast(err.message, true);
        renderFirmwareControl();
      }
    });
    els.myFirmwareInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        els.myFirmwareInput.blur();
      }
    });
  }

  els.notifyToggle.addEventListener('change', async () => {
    try {
      await apiPost('/api/config', { notifications: els.notifyToggle.checked });
    } catch (err) {
      showToast(err.message, true);
    }
  });

  els.autowatchToggle.addEventListener('change', async () => {
    try {
      await apiPost('/api/config', { autoWatch: els.autowatchToggle.checked });
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) fetchState(true);
  });

  fetchState(true);
  setInterval(fetchState, 4000);
  setInterval(() => {
    if (state) render();
  }, 30000);
})();
