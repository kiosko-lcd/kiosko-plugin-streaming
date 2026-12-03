# The official Twitch CLI (github.com/twitchdev/twitch-cli), for its mock Helix API.
FROM golang:1.24-bookworm AS build
RUN go install github.com/twitchdev/twitch-cli@v1.1.25
FROM debian:bookworm-slim
COPY --from=build /go/bin/twitch-cli /usr/local/bin/twitch
WORKDIR /work
ENTRYPOINT ["twitch"]
