#!/usr/bin/env bash
# Runs inside the image from ./Dockerfile (started by ./build.ps1).
# /src = this checkout (read-only), /work = a Docker volume kept between builds, /out = release/omarchy.
set -euo pipefail

work=/work/src
mkdir -p "$work" /work/cache

# Windows node_modules and build outputs contain Windows binaries, so they are never copied.
# rsync keeps excluded paths on the Linux side, so later builds reuse their node_modules.
rsync -a --delete \
  --exclude node_modules --exclude .repos --exclude .vite-plus --exclude .t3 \
  --exclude /release --exclude '/apps/*/dist' --exclude '/apps/*/dist-electron' \
  --exclude '/packages/*/dist' --exclude '/native/*/target' --exclude /.desktop-build.lock \
  /src/ "$work/"
cd "$work"
# The host's build lock guards the host checkout, not this copy; only a killed container run leaves one here.
rm -rf .desktop-build.lock

export CI=true
export pnpm_config_store_dir=/work/cache/pnpm-store
export pnpm_config_cache_dir=/work/cache/pnpm-cache
export ELECTRON_BUILDER_CACHE=/work/cache/electron-builder
export electron_config_cache=/work/cache/electron

# Same package set CI installs for the desktop bundle; skips mobile and marketing.
vp install --filter=t3... --filter=@t3tools/web... --filter=@t3tools/desktop... --filter=@t3tools/scripts...
vp run --filter @t3tools/desktop ensure:electron

rm -rf release
vp run dist:desktop:linux

appimage=$(ls release/*.AppImage | head -n 1)
version=$(node -p 'require("./apps/desktop/package.json").version')

find /out -mindepth 1 -delete
cp "$appimage" /out/Achilles-x86_64.AppImage
cp packaging/omarchy/README.txt /out/
# Lets a directly run AppImage update itself from the release.
cp release/latest-linux.yml /out/
# pacman sorts 0.1.13_achilles.2 below 0.1.13, so the Achilles build number goes in pkgrel.
pkgrel=1
case $version in *-achilles.*) pkgrel=${version##*-achilles.} ;; esac
base=${version%%-achilles.*}
sed -e "s/^pkgver=.*/pkgver=${base//-/_}/" -e "s/^pkgrel=.*/pkgrel=${pkgrel}/" \
  packaging/omarchy/PKGBUILD > /out/PKGBUILD

echo
echo "Done. Linux build is in release/omarchy:"
ls -lh /out
