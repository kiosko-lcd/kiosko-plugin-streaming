# OBS Studio, headless on a virtual display, with its built-in obs-websocket, streaming
# to a local RTMP server (MediaMTX, run beside it) so every state can be reached for real.
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends obs-studio xvfb mesa-utils libgl1-mesa-dri ca-certificates && rm -rf /var/lib/apt/lists/*
RUN ls /usr/lib/x86_64-linux-gnu/obs-plugins/ | tr '\n' ' ' > /obs-plugins.txt
