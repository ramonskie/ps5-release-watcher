# PS5 Release Watcher

A local, single-user dashboard for searching PS5 games on RuTracker and tracking their release threads.

## What it does

- **Search by game** across the whole PS5 category index (675 games / 930+ threads): type a game name and see every relevant thread.
- **Game view** lists all threads for the selected game (Homebrew / unofficial / fpkg / folder variants) with their versions, screenshots and latest activity.
- **Follow a game** to deep-check all of its threads: post #1, the update-log post, edit timestamps, title and version strings.
- Detects:
  - a **new thread opened for a followed game**, including its version and how it compares with previous threads for that game;
  - **thread updates** (edited post / update log / new version);
  - **title version changes** across the whole PS5 category;
  - optional upstream **GitHub releases** for Longshot Oberon (`rimidalv333/longshot-oberon`).
- Banner cards use game screenshots extracted from the thread post and cached locally.
- Desktop notifications via `notify-send` on new versions / new threads (toggleable in the UI).
- **Manual qBittorrent handoff**: configure your qBittorrent WebUI in the topbar **qBittorrent** panel, then use **Add to qBittorrent** on any thread banner. The watcher fetches that thread's RuTracker magnet link and adds it to qBittorrent only when you click the button — nothing is downloaded automatically. Homebrew/fpkg threads without a torrent attached have no magnet link and will show a message.
- No usernames are stored or displayed.

## Run

```bash
npm install
npm start        # http://127.0.0.1:8787
npm run scan     # run one scan without starting the server
```

Environment variables: `PORT` (default `8787`), `HOST` (default `127.0.0.1`), `DATA_DIR` (default `./data`).

Scrapers use the locally installed Brave browser in headless mode to get past Cloudflare (falls back to Chromium if Brave is not found).

## Docker / ghcr.io

A prebuilt image is published to GitHub Container Registry by the workflow in `.github/workflows/docker-publish.yml`:

```text
ghcr.io/ramonskie/ps5-release-watcher:latest
```

Run it with Docker Compose:

```bash
mkdir -p data
docker compose pull      # pull ghcr.io/ramonskie/ps5-release-watcher:latest
docker compose up -d     # http://127.0.0.1:8787
```

Or build the image locally instead of pulling:

```bash
docker compose up -d --build
```

- State, cached images, the browser profile and qBittorrent settings are stored in `./data` on the host.
- The dashboard has no authentication, so the compose port is bound to `127.0.0.1` only. Put a reverse proxy with auth in front if you want remote access.
- The container runs as UID/GID `1000` by default so `./data` is writable. For another host user: `PUID=$(id -u) PGID=$(id -g) docker compose up -d`.
- The image installs Brave because RuTracker's Cloudflare check blocks headless Chromium, and sets `TZ=Europe/Berlin` because the container challenge fails with UTC. Override with `TZ=...` if needed.
- If the GHCR package is private, log in first: `docker login ghcr.io -u <github-user>` (with a token that has `read:packages`), or make the package public in the repository's package settings.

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
