FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ARG CODEX_VERSION
RUN test -n "$CODEX_VERSION" \
    && npm install --global --no-audit --no-fund "@openai/codex@$CODEX_VERSION"
