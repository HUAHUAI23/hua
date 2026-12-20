#!/usr/bin/env bash
# Linux x64 桌面 E2E 使用固定的 LGPL shared 构建，保留 bin 与 lib 的相对位置。
set -euo pipefail
root=${1:?请指定新的 FFmpeg 资源目录}
archive=ffmpeg-n8.1.3-27-g8dca1586f4-linux64-lgpl-shared-8.1.tar.xz
sha256=493e89a48da02b9a7d217b60f7f60c3c917c9bed73459d8a106e5e987da082ef
mkdir "$root"
cd "$root"
curl --fail --location --retry 3 --output "$archive" \
  "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-10-31-12-59/$archive"
echo "$sha256  $archive" | sha256sum --check
tar -xJf "$archive" --strip-components=1
rm "$archive"
