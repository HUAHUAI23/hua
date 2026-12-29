#!/usr/bin/env bash
# Linux x64 桌面 E2E 使用固定的 LGPL shared 构建与随包中文字幕字体，保留 bin、lib 与 fonts 的相对位置。
set -euo pipefail
root=${1:?请指定新的 FFmpeg 资源目录}
archive=ffmpeg-n8.1.3-27-g8dca1586f4-linux64-lgpl-shared-8.1.tar.xz
sha256=493e89a48da02b9a7d217b60f7f60c3c917c9bed73459d8a106e5e987da082ef
font_name=NotoSansCJK-Regular.ttc
font_sha256=b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a
font_url="https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/OTC/$font_name"
mkdir "$root"
cd "$root"
curl --fail --location --retry 3 --output "$archive" \
  "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-10-31-12-59/$archive"
echo "$sha256  $archive" | sha256sum --check
tar -xJf "$archive" --strip-components=1
rm "$archive"

mkdir -p fonts
for system_font in "/usr/share/fonts/opentype/noto/$font_name" "/usr/share/fonts/noto-cjk/$font_name"; do
  if [[ -f "$system_font" ]] && echo "$font_sha256  $system_font" | sha256sum --check --status; then
    cp "$system_font" "fonts/$font_name"
    break
  fi
done
if [[ ! -f "fonts/$font_name" ]]; then
  curl --fail --location --retry 3 --output "fonts/$font_name" "$font_url"
fi
echo "$font_sha256  fonts/$font_name" | sha256sum --check
