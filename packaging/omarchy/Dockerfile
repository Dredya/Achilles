# Linux build toolchain for this fork, so the Omarchy (Arch) app can be built from Windows.
# Mirrors CI and .devcontainer: Ubuntu 24.04, Node from package.json engines, Rust stable, global vp.
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
# Build tools, the libsecret/ImageMagick prerequisites from docs/operations/00_development.md,
# and Electron's runtime libraries (afterPack runs the packaged Electron to warm its cache).
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git xz-utils unzip rsync build-essential python3 pkg-config \
      libsecret-1-dev imagemagick \
      libgtk-3-0t64 libnss3 libasound2t64 libgbm1 libcups2t64 libatk-bridge2.0-0t64 \
      libatspi2.0-0t64 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libxss1 \
      libxtst6 libnotify4 libdrm2 libudev1 \
    && rm -rf /var/lib/apt/lists/*

ARG NODE_VERSION=26.13.1
RUN curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
      | tar -xJ -C /usr/local --strip-components=1

RUN curl -fsSL https://sh.rustup.rs -o /tmp/rustup.sh \
    && sh /tmp/rustup.sh -y --profile minimal --default-toolchain stable \
    && rm /tmp/rustup.sh
ENV PATH=/root/.cargo/bin:$PATH

ENV VP_BIN_DIR=/opt/vite-plus/bin VP_DATA_DIR=/opt/vite-plus VP_CACHE_DIR=/opt/vite-plus/cache
RUN curl -fsSL https://vite.plus -o /tmp/vp.sh \
    && VP_NODE_MANAGER=no bash /tmp/vp.sh \
    && rm /tmp/vp.sh \
    && ln -sf "$VP_BIN_DIR/vp" /usr/local/bin/vp \
    && vp --version
