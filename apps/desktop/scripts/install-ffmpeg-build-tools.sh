#!/usr/bin/env bash
# Install the pinned, prebuilt tools that build-ffmpeg.sh runs. Homebrew is not used: it has no bottles for Intel Macs
# and compiles the tools' dependencies from source there.
# Usage: install-ffmpeg-build-tools.sh <directory>
#   <directory>  new directory; add <directory>/bin to PATH before building
# Needs Python 3.10 or later. On Linux x64, install nasm separately.
set -euo pipefail

scripts=$(cd "$(dirname "$0")" && pwd)
nasm_version=3.02
nasm_sha256=4c1bbb09853f5f5ffc9b7832cbc9366c4761bc79ce7ffb148b0e427e5f3fa114

mkdir "$1"
directory=$(cd "$1" && pwd)
mkdir "$directory/bin"
python3 -m venv "$directory/python"
"$directory/python/bin/python3" -m pip install --quiet --disable-pip-version-check --no-deps --only-binary :all: \
  --require-hashes -r "$scripts/ffmpeg-build-requirements.txt"
# Expose only the tools, so that the virtual environment's python3 does not replace the caller's.
for tool in meson ninja pkg-config; do ln -s "../python/bin/$tool" "$directory/bin/$tool"; done

# Only x86_64 assembly uses nasm, and the official macOS archive contains only Intel code.
if [ "$(uname -sm)" = 'Darwin x86_64' ]; then
  archive=$directory/nasm.zip
  curl --fail --silent --show-error --location --retry 3 --connect-timeout 20 --max-time 60 --output "$archive" \
    "https://www.nasm.us/pub/nasm/releasebuilds/$nasm_version/macosx/nasm-$nasm_version-macosx.zip"
  echo "$nasm_sha256  $archive" | shasum -a 256 --check
  unzip -q -j "$archive" "nasm-$nasm_version/nasm" -d "$directory/bin"
  rm "$archive"
  "$directory/bin/nasm" -v
fi

for tool in meson ninja pkg-config; do
  echo "$tool $(PKG_CONFIG_PATH=$directory "$directory/bin/$tool" --version)"
done
