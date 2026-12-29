#!/bin/sh
# 发行流程将标签版本写入这个脚本。可选参数是已下载发行文件所在的目录。
set -eu
umask 077
version='@VERSION@'
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=mac ;;
  *) echo '仅支持 Linux 和 macOS' >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=arm64 ;;
  x86_64|amd64) arch=x64 ;;
  *) echo '仅支持 x64 和 arm64' >&2; exit 1 ;;
esac
name="hua-web-$version-$os-$arch.tar.gz"
base="$HOME/.local/opt/hua-web"
mkdir -p "$base"
tmp=$(mktemp -d "$base/.download.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
for file in "$name" "$name.sha256"; do
  if [ "$#" -eq 1 ]; then
    cp "$1/$file" "$tmp/$file"
  elif [ "$#" -eq 0 ]; then
    curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 -o "$tmp/$file" \
      "https://github.com/HUAHUAI23/hua/releases/download/hua-web-v$version/$file"
  else
    echo '用法：sh install-hua-web.sh [下载目录]' >&2
    exit 1
  fi
done
cd "$tmp"
if command -v sha256sum >/dev/null 2>&1; then
  digest=$(sha256sum "$name")
else
  digest=$(shasum -a 256 "$name")
fi
if [ "$digest" != "$(cat "$name.sha256")" ]; then
  echo 'SHA-256 不匹配，已停止安装。请重新下载。' >&2
  exit 1
fi
mkdir payload
tar -xzf "$name" -C payload
test "$(cat payload/version)" = "$version"
payload/bin/node payload/manage.mjs install
