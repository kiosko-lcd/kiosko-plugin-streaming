#!/usr/bin/env bash
# Real services to test the plugin against, in Docker (works with rootless Docker):
#
#   scripts/e2e.sh obs up      OBS 30 headless (obs-websocket 5 on 4455, password kiosko-e2e-only)
#                              and MediaMTX as its RTMP server on 1935, both on the host's network
#   scripts/e2e.sh obs down
#   scripts/e2e.sh twitch up   the official Twitch CLI's mock API on 8080 (scripts/e2e/twitch)
#   scripts/e2e.sh twitch down
#
# Then: node --conditions=source scripts/capture-obs.ts (or capture-twitch.ts).
# The images are built from scripts/e2e/*/Dockerfile (`docker build` needs --network host here).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
what=${1:-}; how=${2:-up}
case "$what/$how" in
  obs/up)
    docker build --network host -q -t kiosko-e2e-obs "$here/e2e/obs" >/dev/null
    home=$(mktemp -d); cp -r "$here/e2e/obs/config/obs-studio" "$home/"
    docker run --rm -d --name kiosko-e2e-rtmp --network host bluenviron/mediamtx:1.9.3 >/dev/null
    docker run --rm -d --name kiosko-e2e-obs --network host -v "$home:/root/.config" -v "$here/e2e/obs/run-obs.sh:/run-obs.sh:ro" --entrypoint /run-obs.sh kiosko-e2e-obs >/dev/null
    for _ in $(seq 1 30); do (echo > /dev/tcp/127.0.0.1/4455) 2>/dev/null && break; sleep 1; done
    echo "OBS on ws://127.0.0.1:4455, RTMP on 1935 (config copy in $home)";;
  obs/down) docker rm -f kiosko-e2e-obs kiosko-e2e-rtmp >/dev/null 2>&1 || true;;
  twitch/up)
    docker build --network host -q -t kiosko-e2e-twitch-cli "$here/e2e/twitch" >/dev/null
    docker run --rm -d --name kiosko-e2e-twitch --network host --entrypoint sh kiosko-e2e-twitch-cli -c 'twitch mock-api generate -c 1 >/work/generate.txt 2>&1; twitch mock-api start -p 8080' >/dev/null
    for _ in $(seq 1 30); do (echo > /dev/tcp/127.0.0.1/8080) 2>/dev/null && break; sleep 1; done
    docker exec kiosko-e2e-twitch cat /work/generate.txt;;
  twitch/down) docker rm -f kiosko-e2e-twitch >/dev/null 2>&1 || true;;
  *) echo "usage: $0 obs|twitch up|down" >&2; exit 2;;
esac
