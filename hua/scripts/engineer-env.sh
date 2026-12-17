#!/usr/bin/env bash
# 为共用开发机上的某个角色加载隔离的开发环境（见 hua/docs/15-dev-environment.md §2）。
# 用法：source hua/scripts/engineer-env.sh <B0|E1|E2|E3|E4|E5|E6|E7|CI>

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  echo "请用 source 加载：source hua/scripts/engineer-env.sh E2" >&2
  exit 1
fi

_hua_role="${1:-}"
case "$_hua_role" in
  B0) _hua_port_base=3000 ;;
  E1) _hua_port_base=3100 ;;
  E2) _hua_port_base=3200 ;;
  E3) _hua_port_base=3300 ;;
  E4) _hua_port_base=3400 ;;
  E5) _hua_port_base=3500 ;;
  E6) _hua_port_base=3600 ;;
  E7) _hua_port_base=3700 ;;
  CI) _hua_port_base=3900 ;;
  *) echo "未知角色：'$_hua_role'（可选 B0、E1、E2、E3、E4、E5、E6、E7、CI）" >&2; return 1 ;;
esac

export HUA_ROLE="$_hua_role"
if [ "$_hua_role" = "CI" ]; then
  export HUA_HOME="${RUNNER_TEMP:-$HOME}/.hua-dev/CI"
else
  export HUA_HOME="$HOME/.hua-dev/$_hua_role"
fi
export DSH_HOME="$HUA_HOME/dsh"
export DSH_CLIENT_TITLE="Hua"
export HUA_PORT_BASE="$_hua_port_base"
export HUA_WEB_PORT="$((_hua_port_base + 1))"
export DSH_DESKTOP_USER_DATA_DIR="$HUA_HOME/electron-user-data"
export DSH_DESKTOP_MAIN_INSPECT_PORT="$((_hua_port_base + 27))"
export DSH_DESKTOP_RENDERER_DEBUG_PORT="$((_hua_port_base + 28))"
export DSH_DESKTOP_HOST_INSPECT_PORT="$((_hua_port_base + 29))"
mkdir -p "$HUA_HOME" "$DSH_HOME"

# 环境目录：从仓库根目录向上查找第一个 .hua-env/（共用开发机上是 ~/pro/hua-mina/.hua-env），找不到时用 ~/.config/hua
_hua_dir="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
HUA_ENV_DIR="$HOME/.config/hua"
while [ "$_hua_dir" != "/" ]; do
  if [ -d "$_hua_dir/.hua-env" ]; then HUA_ENV_DIR="$_hua_dir/.hua-env"; break; fi
  _hua_parent="$(dirname "$_hua_dir")" || return 1
  # Git Bash 的盘符根目录（如 D:/）的父目录仍是它自身。
  [ "$_hua_parent" != "$_hua_dir" ] || break
  _hua_dir="$_hua_parent"
done
export HUA_ENV_DIR

# 加载一个环境文件（KEY=VALUE 格式）；权限必须是 600
_hua_load() {
  [ -f "$1" ] || return 1
  if [ "$(stat -c %a "$1")" != "600" ]; then
    echo "警告：$1 的权限应为 600（chmod 600 $1）" >&2
  fi
  set -a
  # shellcheck disable=SC1090
  . "$1"
  set +a
}

# <角色>.env 中可以写 HUA_ENV_INCLUDE="cloud-dev"，再加载 .hua-env/cloud-dev.env 等共享文件
HUA_ENV_INCLUDE=""
if _hua_load "$HUA_ENV_DIR/$_hua_role.env"; then
  for _hua_inc in $HUA_ENV_INCLUDE; do
    _hua_load "$HUA_ENV_DIR/$_hua_inc.env" || echo "警告：没有找到 $HUA_ENV_DIR/$_hua_inc.env" >&2
  done
else
  echo "提示：没有找到 $HUA_ENV_DIR/$_hua_role.env，使用默认配置（模型为 mock）" >&2
fi
export HUA_MODEL_MODE="${HUA_MODEL_MODE:-mock}"

_hua_git_name="$(git config user.name 2>/dev/null || true)"
if [ "$_hua_role" != "CI" ]; then
  case "$_hua_git_name" in
    "$_hua_role"-*) ;;
    *) echo "警告：当前克隆的 git user.name 是 '$_hua_git_name'，应为 '$_hua_role-<名字>'（见 12 §2）" >&2 ;;
  esac
fi

echo "已加载 $_hua_role：HUA_HOME=$HUA_HOME，端口段 ${_hua_port_base}–$((_hua_port_base + 99))，模型 $HUA_MODEL_MODE，环境目录 $HUA_ENV_DIR"
unset _hua_role _hua_port_base _hua_git_name _hua_dir _hua_parent _hua_inc
unset -f _hua_load
