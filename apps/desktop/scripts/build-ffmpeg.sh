#!/usr/bin/env bash
# Build the LGPL shared FFmpeg payload for the host architecture from extracted, checksum-verified sources.
# prepare-ffmpeg.ts downloads the sources named in ffmpeg-lock.json, runs this on macOS or Linux and caches the output.
# The third-party libraries are linked statically into FFmpeg's own shared libraries, so only libav* and libsw* ship.
# Usage: build-ffmpeg.sh <sources> <work> <output>
#   <sources>  one directory per component: ffmpeg openh264 dav1d freetype fribidi harfbuzz libass
#   <work>     disposable build directory
#   <output>   new directory receiving bin/, lib/ and configure.txt
# macOS callers set MACOSX_DEPLOYMENT_TARGET. Linux packaging uses patchelf for relocatable library lookup.
set -euo pipefail

sources=$1
work=$2
output=$3
prefix=$work/prefix
jobs=${HUA_FFMPEG_BUILD_JOBS:-$(getconf _NPROCESSORS_ONLN)}
for tool in meson ninja pkg-config; do
  command -v "$tool" >/dev/null || { echo "build-ffmpeg: $tool is required; run install-ffmpeg-build-tools.sh and add its bin directory to PATH" >&2; exit 1; }
done
if [ "$(uname -m)" = x86_64 ] && ! command -v nasm >/dev/null; then
  echo "build-ffmpeg: nasm is required on x86_64; on macOS run install-ffmpeg-build-tools.sh and add its bin directory to PATH" >&2
  exit 1
fi

# Only the pinned static dependencies below are visible; Homebrew and system packages are not.
export PKG_CONFIG_LIBDIR=$prefix/lib/pkgconfig
unset PKG_CONFIG_PATH

build() {
  local name=$1
  shift
  meson setup "$work/$name" "$sources/$name" --prefix "$prefix" --libdir lib --buildtype release \
    --default-library static --wrap-mode nodownload "$@"
  meson compile -C "$work/$name" -j "$jobs"
  meson install -C "$work/$name" --no-rebuild --quiet
}

build openh264 -Dtests=disabled
# openh264 is C++, but its pkg-config file does not name the C++ runtime that static consumers must link.
if [ "$(uname)" = Darwin ]; then cxx=-lc++; else cxx=-lstdc++; fi
echo "Libs.private: $cxx" >> "$prefix/lib/pkgconfig/openh264.pc"
build dav1d -Denable_tools=false -Denable_tests=false
build freetype -Dbrotli=disabled -Dbzip2=disabled -Dharfbuzz=disabled -Dpng=disabled -Dtests=disabled -Dzlib=internal
build fribidi -Ddocs=false -Dbin=false -Dtests=false
build harfbuzz -Dauto_features=disabled -Dfreetype=enabled -Dtests=disabled -Dutilities=disabled \
  -Draster=disabled -Dvector=disabled -Dgpu=disabled -Dsubset=disabled
# No system font provider: captions may only use the font shipped beside the binaries.
build libass -Dauto_features=disabled -Dasm=auto -Drequire-system-font-provider=false

platform=()
if [ "$(uname)" = Darwin ]; then
  platform=(--install-name-dir=@rpath --extra-ldexeflags=-Wl,-rpath,@executable_path/../lib)
fi
mkdir "$work/ffmpeg"
cd "$work/ffmpeg"
# No --enable-gpl, --enable-nonfree or --enable-version3: the result is LGPL 2.1 or later.
"$sources/ffmpeg/configure" --prefix="$prefix" --enable-shared --disable-static --disable-autodetect \
  --disable-debug --disable-doc --disable-ffplay --disable-network \
  --disable-indevs --enable-indev=lavfi --disable-outdevs \
  --enable-zlib --enable-libopenh264 --enable-libdav1d --enable-libass --enable-libfreetype --enable-libfribidi --enable-libharfbuzz \
  --pkg-config-flags=--static ${platform[@]+"${platform[@]}"}
make -j "$jobs"
make install

mkdir -p "$output/bin" "$output/lib"
cp "$prefix/bin/ffmpeg" "$prefix/bin/ffprobe" "$output/bin/"
# Ship each library once, as a regular file under the major-version name that the loader requests.
for library in avcodec avdevice avfilter avformat avutil swresample swscale; do
  # pkg-config reports the full library version, such as 62.28.103.
  version=$(pkg-config --modversion "lib$library")
  if [ "$(uname)" = Darwin ]; then file=lib$library.${version%%.*}.dylib; else file=lib$library.so.${version%%.*}; fi
  cp -L "$prefix/lib/$file" "$output/lib/$file"
done
if [ "$(uname)" = Darwin ]; then
  codesign --force --sign - "$output"/bin/* "$output"/lib/*
else
  patchelf --set-rpath '$ORIGIN/../lib' "$output"/bin/*
  patchelf --set-rpath '$ORIGIN' "$output"/lib/*
fi
# Runs the relocated copy, so a library that cannot be found beside the programs fails the build here.
"$output/bin/ffmpeg" -hide_banner -buildconf > "$output/configure.txt"
