'use strict';

function parseMagnetHash(magnetUrl) {
  const m = String(magnetUrl || '').match(/[?&]xt=urn:btih:([a-z0-9]+)/i);
  if (!m) return null;
  const raw = m[1];
  if (/^[a-f0-9]{40}$/i.test(raw)) return raw.toLowerCase();
  if (/^[a-z2-7]{32}$/i.test(raw)) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = '';
    for (const ch of raw.toUpperCase()) {
      const val = alphabet.indexOf(ch);
      if (val < 0) return null;
      bits += val.toString(2).padStart(5, '0');
    }
    let hex = '';
    for (let i = 0; i + 8 <= bits.length && hex.length < 40; i += 8) {
      hex += parseInt(bits.slice(i, i + 8), 2)
        .toString(16)
        .padStart(2, '0');
    }
    return hex.length === 40 ? hex : null;
  }
  return null;
}

module.exports = { parseMagnetHash };
