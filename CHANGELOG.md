# Changelog

All notable changes to PS5 Release Watcher are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `docker-compose.all.yml` all-in-one stack for PS5 Release Watcher, qBittorrent and ps5upload with a shared downloads volume.
- qBittorrent defaults from `QBITTORRENT_URL`, `QBITTORRENT_USERNAME`, `QBITTORRENT_PASSWORD`, `QBITTORRENT_CATEGORY` and `QBITTORRENT_SAVE_PATH` when no settings are saved in the UI; the all-in-one compose file uses them to preconfigure the watcher and seed qBittorrent's WebUI login.

## [0.1.6] - 2026-12-29

### Fixed

- Adding a torrent with qBittorrent category set and Save path left blank now enables Automatic Torrent Management so qBittorrent uses the category's save path instead of the default save path.

## [0.1.5] - 2026-12-28

### Changed

- Renamed the finished qBittorrent status label from “qBittorrent done” to “Downloaded”.

### Fixed

- Firmware comment translations now fall back from Google Translate to Bing Translator (and MyMemory as a last resort) when Google returns HTTP 429 or is otherwise unavailable, with in-memory caching and a cooldown for blocked providers.

## [0.1.4] - 2026-12-28

### Added

- **qBittorrent torrent status for watched games**: when qBittorrent is configured, the watcher periodically reads the torrent list and shows whether a followed game or watched thread is already in qBittorrent — downloading (with progress and speed), paused, finished, or error.
- Status badges on game cards, the game detail header, and each thread banner; thread banners replace the add button with a live progress/status pill while the torrent is present.
- Background magnet-hash resolution for watched/followed threads: magnet links are fetched in a single browser session and cached as `btih` infohashes, so torrents match reliably even when renamed in qBittorrent.
- Torrent matching also inspects the torrent content filename/folder (for example, `PPSA08560` containing `Split Fiction [PPSA08560].zip`), with title matching kept as a fallback for threads without a resolved magnet hash.
- **Torrent update detection**: when the magnet hash in a watched thread changes, the watcher shows a “Torrent updated” badge, displays the old → new hash, changes the button to “Add updated torrent to qBittorrent”, adds a “Torrent updated” event to Recent changes, and ignores the outdated torrent in qBittorrent until the new one is added.
- qBittorrent modal now shows the last status check time, torrent count, and any status-check error.
- Dashboard screenshots in the README.

### Changed

- Cached magnet hashes are refreshed from the topic page during scans, and removed when the torrent is removed from the post.
- Magnet cache is cleared after scans so re-adding an updated torrent always fetches the new magnet link.

## [0.1.3] - 2026-12-28

### Added

- Comment-based firmware reports: tracked threads are scanned across comment pages for firmware mentions such as `13.60`, `4.50`, or `9.xx`.
- Firmware reports are grouped by firmware version with works/issues/question/mention counts, links to the source comment, and English translations of Russian comments (disable with `TRANSLATE_COMMENTS=0`).
- **My FW** topbar setting to highlight matching firmware reports, search firmware versions, and receive an event/notification when a new comment mentions the configured firmware in a followed game.

### Changed

- Docker Compose file is now pull-only; local builds are documented as a separate `docker build` command before `docker compose up -d`.

## [0.1.2] - 2026-12-28

### Changed

- Use port `8788` consistently inside and outside the container (`Dockerfile`, `docker-compose.yml`, and README), avoiding the host port `8787` already used by readarr.
- Compose still maps `8788:8788`; local `npm start` default also uses `8788`.

## [0.1.1] - 2026-12-28

### Added

- Configurable scan interval in the topbar **Scan** dropdown, ranging from every 30 minutes to weekly.
- Migration defaulting existing installs from 30-minute scans to once-daily scans while preserving an explicitly configured interval.

### Changed

- Default scan schedule changed to once a day.

## [0.1.0] - 2026-12-28

### Added

- Initial release.
- PS5 category index and game search across RuTracker threads.
- Follow games to deep-check all of their threads, detecting new threads, post/update-log edits, title changes, and version changes.
- Thread banners with locally cached game screenshots and version details.
- Desktop notifications via `notify-send` for new versions, new threads, and followed-game changes.
- Manual qBittorrent handoff: configure qBittorrent WebUI credentials, optional category and save path, then add a thread’s magnet link to qBittorrent on demand.
- Dockerfile, Docker Compose setup, and GitHub Container Registry publishing workflow.

[Unreleased]: https://github.com/ramonskie/ps5-release-watcher/compare/v0.1.6...HEAD
[0.1.6]: https://github.com/ramonskie/ps5-release-watcher/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/ramonskie/ps5-release-watcher/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/ramonskie/ps5-release-watcher/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/ramonskie/ps5-release-watcher/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/ramonskie/ps5-release-watcher/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/ramonskie/ps5-release-watcher/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/ramonskie/ps5-release-watcher/releases/tag/v0.1.0
