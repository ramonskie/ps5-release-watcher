# PS5 Release Watcher

A local, single-user dashboard for searching PS5 games on RuTracker and tracking their release threads.

## What it does

- **Search by game** across the whole PS5 category index (675 games / 930+ threads): type a game name and see every relevant thread.
- **Game view** lists all threads for the selected game (Homebrew / unofficial / fpkg / folder variants) with their versions, screenshots and latest activity.
- **Follow a game** to deep-check all of its threads: post #1, the update-log post, edit timestamps, title and version strings.
- **Comment-based firmware reports**: tracked threads are scanned across all comment pages for firmware mentions (e.g. `13.60`, `4.50`, `9.xx`). Reports are grouped by firmware version with works/issues/question counts and links to the source comment. Set **My FW** in the topbar to highlight matching reports and get an event/notification when a new comment mentions your firmware in a followed game. Firmware versions are also searchable (try `13.60`).
- Detects:
  - a **new thread opened for a followed game**, including its version and how it compares with previous threads for that game;
  - **thread updates** (edited post / update log / new version);
  - **title version changes** across the whole PS5 category;
  - optional upstream **GitHub releases** for Longshot Oberon (`rimidalv333/longshot-oberon`).
- Banner cards use game screenshots extracted from the thread post and cached locally.
- Scheduled scans default to **once a day** and the interval is configurable from the topbar **Scan** dropdown (30 min up to weekly). **Refresh now** triggers an immediate scan.
- Desktop notifications via `notify-send` on new versions / new threads (toggleable in the UI).
- **Manual qBittorrent handoff + status**: configure your qBittorrent WebUI in the topbar **qBittorrent** panel, then use **Add to qBittorrent** on any thread banner. The watcher fetches that thread's RuTracker magnet link and adds it to qBittorrent only when you click the button — nothing is downloaded automatically. Homebrew/fpkg threads without a torrent attached have no magnet link and will show a message. Once configured, the watcher periodically reads your qBittorrent torrent list and shows whether a watched game or thread is already in qBittorrent — **downloading** (with progress and speed), **paused**, **finished**, or **error** — on game cards, the game detail view and each thread banner (matched primarily by magnet infohash — watched thread magnets are resolved in the background and cached — with torrent name/content filename matching as a fallback).
- No usernames are stored or displayed.

## Screenshots

### Dashboard overview

Search, followed games, the selected game banner and the firmware report summary.

![Dashboard overview](docs/screenshots/overview.png)

### Comment-based firmware reports

Reports grouped by firmware version, with **My FW** (`13.60`) highlighted, works/issues/question/mention counts and English translations (original Russian is expandable).

![Firmware reports](docs/screenshots/firmware-reports.png)

### Game threads

All threads for a followed game, with aligned banners and per-thread firmware reports.

![Game threads](docs/screenshots/threads.png)

### Search and format filters

Search across the PS5 category by game name, format (`fpkg`, `exFAT`, `folder`) or firmware version.

![Search results](docs/screenshots/search.png)

### Manual qBittorrent handoff

Configure qBittorrent WebUI and add a thread's magnet link only when you click **Add to qBittorrent**.

![qBittorrent settings](docs/screenshots/qbittorrent.png)

## Run

```bash
npm install
npm start        # http://127.0.0.1:8788
npm run scan     # run one scan without starting the server
```

Environment variables: `PORT` (default `8788`), `HOST` (default `127.0.0.1`), `DATA_DIR` (default `./data`). Set `TRANSLATE_COMMENTS=0` to disable English translation of Russian firmware comments. qBittorrent defaults can be supplied with `QBITTORRENT_URL`, `QBITTORRENT_USERNAME`, `QBITTORRENT_PASSWORD`, `QBITTORRENT_CATEGORY` and `QBITTORRENT_SAVE_PATH`; settings saved from the UI take precedence.

Scrapers use the locally installed Brave browser in headless mode to get past Cloudflare (falls back to Chromium if Brave is not found).

## Docker / ghcr.io

A prebuilt image is published to GitHub Container Registry by the workflow in `.github/workflows/docker-publish.yml`:

```text
ghcr.io/ramonskie/ps5-release-watcher:latest
```

Run it with Docker Compose:

```bash
docker compose pull      # pull ghcr.io/ramonskie/ps5-release-watcher:latest
docker compose up -d     # http://127.0.0.1:8788 (or http://<docker-host>:8788)
```

Or build the image locally instead of pulling:

```bash
docker build -t ghcr.io/ramonskie/ps5-release-watcher:latest .
docker compose up -d
```

- State, cached images, the browser profile and qBittorrent settings are stored in the named Docker volume `ps5-release-watcher-data` (mounted at `/app/data`).
- The app listens on port `8788` both inside and outside the container (`8788:8788`); `8787` is already used by readarr on the Dockhand host. Use `"127.0.0.1:8788:8788"` instead if you want to restrict access to the Docker host (the dashboard has no authentication).
- The image installs Brave because RuTracker's Cloudflare check blocks headless Chromium, and sets `TZ=Europe/Berlin` because the container challenge fails with UTC. Override with `TZ=...` if needed.
- If the GHCR package is private, log in first: `docker login ghcr.io -u <github-user>` (with a token that has `read:packages`), or make the package public in the repository's package settings.
- To migrate existing local data into the named volume:
  ```bash
  docker volume create ps5-release-watcher-data
  docker run --rm -v ps5-release-watcher-data:/target -v "$PWD/data":/source:ro alpine sh -c 'cp -a /source/. /target/'
  ```

### All-in-one stack (watcher + qBittorrent + ps5upload)

`docker-compose.all.yml` runs all three services together, preconfigures the
watcher's qBittorrent connection, and shares a `ps5-downloads` volume between
qBittorrent (`/downloads`) and ps5upload (`/pkgs:ro`). Deploy it and use the
watcher's **Add to qBittorrent** button; the downloaded files then appear in
ps5upload's file browser under `/pkgs`:

```bash
export PS5_ADDR=192.168.1.50              # your PS5's IP
export PS5UPLOAD_ALLOW_IP=192.168.1.0/24  # who may use ps5upload
docker compose -f docker-compose.all.yml up -d
```

- Watcher: `http://<docker-host>:8788`
- qBittorrent WebUI: `http://<docker-host>:8090` — login is `admin` / `ps5watcher` by default (change it in the UI, or set `QBITTORRENT_USERNAME` and `QBITTORRENT_PASSWORD` before first start)
- ps5upload Web UI: `http://<docker-host>:19113` (`https://<docker-host>:19114` for browser controller/audio features)

How the defaults are wired:

- The watcher gets `QBITTORRENT_URL=http://qbittorrent:8090`,
  `QBITTORRENT_USERNAME`, `QBITTORRENT_PASSWORD` and `QBITTORRENT_CATEGORY=ps5`
  from the compose file. These environment variables are used as defaults when
  `data/qbittorrent.json` has no saved value, so settings saved in the UI still
  take precedence.
- On first start, `docker/qbittorrent-init.sh` (mounted into
  `/custom-cont-init.d`) seeds qBittorrent's WebUI credentials and the
  `/downloads` save path. It runs only when no password is configured yet, so
  changing the password later is preserved. Keep the `docker/` directory next
  to the compose file.
- Torrents added by the watcher use the `ps5` category, so they land in
  `/downloads/ps5` and show up in ps5upload as `/pkgs/ps5`. ps5upload uses host
  networking so the PS5 can reach the engine for stream installs.

### Publishing a new version

Push a version tag (or publish a GitHub Release for it):

```bash
git tag v1.0.0
git push origin v1.0.0
```

The workflow builds and pushes `1.0.0`, `1.0`, `1`, `v1.0.0` and `latest` to `ghcr.io/ramonskie/ps5-release-watcher`. Manually running the workflow builds the `edge` tag.

## Notes

- Updates in these threads are usually edits to post #1/#2 rather than new replies, so the watcher hashes the first post, the update block, edit timestamps and title.
- Pages are fetched as windows-1251 and parsed with Cheerio.
- State lives in `data/state.json`; cached screenshots live in `data/images/`. qBittorrent settings (WebUI URL, username, password, optional category/save path) are stored locally in `data/qbittorrent.json` with mode `0600` and the password is never sent back to the browser.
- Default followed game is your Zelda: Ocarina of Time thread's game (`6950760`); all Ocarina of Time threads are tracked with it.
