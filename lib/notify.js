'use strict';

const { spawn } = require('child_process');

function notifyDesktop(event) {
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return;
  let title = 'PS5 Release Watcher';
  if (event.type === 'new-version') title = 'New version posted';
  else if (event.type === 'new-topic') title = 'New PS5 release';
  else if (event.type === 'update') title = 'Release update';
  else if (event.type === 'firmware') title = `Firmware ${event.firmwareVersion || ''} mentioned`;

  const game = event.gameTitle || event.title || 'PS5 release';
  const bodyParts = [game];
  if (event.type !== 'firmware' && (event.from || event.to)) {
    bodyParts.push(`${event.from || '—'} → ${event.to || '—'}`);
  }
  if (event.summary && event.summary !== `${event.from || ''} → ${event.to || ''}`) {
    bodyParts.push(event.summary);
  }
  const body = bodyParts.join(' · ').slice(0, 300);

  try {
    const child = spawn(
      'notify-send',
      ['-a', 'PS5 Release Watcher', '-i', 'applications-games-symbolic', '-t', '12000', title, body],
      { stdio: 'ignore', detached: true }
    );
    child.on('error', () => {});
    child.unref();
  } catch (_err) {
    // Notification failures should never break a scan.
  }
}

module.exports = { notifyDesktop };
