#!/bin/sh
# Inside the container: a virtual display, then OBS with the WebSocket server on 4455.
Xvfb :99 -screen 0 1280x720x24 -nolisten tcp >/dev/null 2>&1 &
sleep 1
export DISPLAY=:99 LIBGL_ALWAYS_SOFTWARE=1 QT_QPA_PLATFORM=xcb
exec obs --disable-shutdown-check --disable-updater --minimize-to-tray
