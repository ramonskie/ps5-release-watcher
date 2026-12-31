#!/usr/bin/with-contenv bash
set -euo pipefail

# Pre-seed qBittorrent's WebUI credentials so the watcher can talk to it out of
# the box in docker-compose.all.yml. Existing credentials are never overwritten,
# so changing the password in the qBittorrent UI keeps working.

CONF_DIR="/config/qBittorrent"
CONF="$CONF_DIR/qBittorrent.conf"
USERNAME="${QBITTORRENT_USERNAME:-admin}"
PASSWORD="${QBITTORRENT_PASSWORD:-ps5watcher}"

if [ -f "$CONF" ] && grep -q '^Password_PBKDF2=' "$CONF"; then
  echo "[ps5-qbt-init] WebUI credentials already configured; leaving qBittorrent.conf alone"
  exit 0
fi

mkdir -p "$CONF_DIR"

python3 - "$CONF" "$USERNAME" "$PASSWORD" <<'PY'
import base64
import configparser
import hashlib
import os
import sys

conf_path, username, password = sys.argv[1:4]

salt = os.urandom(16)
key = hashlib.pbkdf2_hmac("sha512", password.encode("utf-8"), salt, 100000, 64)
password_hash = base64.b64encode(salt).decode("ascii") + ":" + base64.b64encode(key).decode("ascii")

try:
    with open(conf_path, "r", encoding="utf-8") as handle:
        existing = handle.read()
except FileNotFoundError:
    existing = ""

parser = configparser.RawConfigParser(strict=False)
parser.optionxform = str
if existing.strip():
    parser.read_string(existing)

defaults = {
    "BitTorrent": {
        r"Session\DefaultSavePath": "/downloads/",
        r"Session\TempPath": "/downloads/incomplete/",
        r"Session\Port": "6881",
    },
    "LegalNotice": {
        "Accepted": "true",
    },
    "WebUI": {
        "Address": "*",
        "ServerDomains": "*",
    },
}

for section, values in defaults.items():
    if not parser.has_section(section):
        parser.add_section(section)
    for key, value in values.items():
        if not parser.has_option(section, key):
            parser.set(section, key, value)

parser.set("WebUI", "Username", username)
parser.set("WebUI", "Password_PBKDF2", f"@ByteArray({password_hash})")

with open(conf_path, "w", encoding="utf-8") as handle:
    parser.write(handle, space_around_delimiters=False)

print(f"[ps5-qbt-init] wrote qBittorrent WebUI credentials for user {username!r}")
PY

chown -R "${PUID:-1000}:${PGID:-1000}" "$CONF_DIR"
