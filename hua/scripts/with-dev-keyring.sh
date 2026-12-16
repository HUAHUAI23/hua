#!/usr/bin/env bash
# 仅用于无桌面 Linux 开发与测试：在隔离的 D-Bus 会话中启动测试 keyring，
# 使 Electron safeStorage 能使用 kwallet5 后端而不是 basic_text，不改动生产安全逻辑。
#
# 用法：
#   source hua/scripts/engineer-env.sh E5 >/dev/null && \
#     bash hua/scripts/with-dev-keyring.sh pnpm run start:desktop
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "用法：bash hua/scripts/with-dev-keyring.sh <command> [args...]" >&2
  exit 2
fi

if [ "${NODE_ENV:-}" = "production" ]; then
  echo "拒绝在 NODE_ENV=production 下启动开发测试 keyring" >&2
  exit 1
fi

if [ -z "${HUA_HOME:-}" ]; then
  echo "请先通过 source hua/scripts/engineer-env.sh <角色> 设置隔离的 HUA_HOME" >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "缺少 python3，无法校验路径并启动开发测试 keyring" >&2
  exit 1
fi

resolved_hua_home="$(python3 -c '
import os, sys

home = os.environ.get("HOME") or os.path.expanduser("~")
prod_dir = os.path.realpath(os.path.join(home, ".hua"))
hua_home = os.path.realpath(sys.argv[1])
store_path = os.path.realpath(os.path.join(hua_home, "dev-keyring.json"))

for target in (hua_home, store_path):
    if os.path.commonpath([prod_dir, target]) == prod_dir:
        sys.exit(1)

print(hua_home)
' "$HUA_HOME")" || {
  echo "拒绝把开发测试 keyring 指向生产目录 $HUA_HOME" >&2
  exit 1
}

if ! command -v dbus-run-session >/dev/null 2>&1; then
  echo "缺少 dbus-run-session，无法创建隔离 D-Bus 会话" >&2
  exit 1
fi

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
keyring_script="$script_dir/dev-keyring-dbus.py"
store_path="$resolved_hua_home/dev-keyring.json"

exec dbus-run-session -- bash -euo pipefail -c '
  keyring_script="$1"
  resolved_hua_home="$2"
  store_path="$3"
  shift 3

  ready_file="$(mktemp "${resolved_hua_home}/.dev-keyring-ready.XXXXXX")"
  rm -f "$ready_file"

  python3 "$keyring_script" --store "$store_path" --ready-file "$ready_file" &
  daemon_pid=$!

  cleanup() {
    rm -f "$ready_file"
    if kill -0 "$daemon_pid" 2>/dev/null; then
      kill "$daemon_pid" 2>/dev/null || true
      wait "$daemon_pid" 2>/dev/null || true
    fi
  }
  trap cleanup EXIT

  for _ in $(seq 1 50); do
    if [ -f "$ready_file" ]; then
      break
    fi
    if ! kill -0 "$daemon_pid" 2>/dev/null; then
      echo "开发测试 keyring 进程提前退出" >&2
      exit 1
    fi
    sleep 0.1
  done

  if [ ! -f "$ready_file" ]; then
    echo "等待开发测试 keyring 就绪超时" >&2
    exit 1
  fi
  rm -f "$ready_file"

  export XDG_CURRENT_DESKTOP=KDE
  export KDE_SESSION_VERSION=5
  "$@"
' _ "$keyring_script" "$resolved_hua_home" "$store_path" "$@"
