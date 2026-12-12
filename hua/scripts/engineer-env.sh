#!/usr/bin/env bash
# 为共用开发机上的某个角色加载隔离的开发环境（见 hua/docs/15-dev-environment.md §2）。
# 用法：source hua/scripts/engineer-env.sh <B0|E1|E2|E3|E4>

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
  *) echo "未知角色：'$_hua_role'（可选 B0、E1、E2、E3、E4）" >&2; return 1 ;;
esac

export HUA_ROLE="$_hua_role"
export HUA_HOME="$HOME/.hua-dev/$_hua_role"
export DSH_HOME="$HUA_HOME/dsh"
export HUA_PORT_BASE="$_hua_port_base"
export HUA_WEB_PORT="$((_hua_port_base + 1))"
export DSH_DESKTOP_HOST_INSPECT_PORT="$((_hua_port_base + 29))"
mkdir -p "$HUA_HOME" "$DSH_HOME"

_hua_env_file="$HOME/.config/hua/$_hua_role.env"
if [ -f "$_hua_env_file" ]; then
  if [ "$(stat -c %a "$_hua_env_file")" != "600" ]; then
    echo "警告：$_hua_env_file 的权限应为 600（chmod 600 $_hua_env_file）" >&2
  fi
  set -a
  # shellcheck disable=SC1090
  . "$_hua_env_file"
  set +a
else
  echo "提示：没有找到 $_hua_env_file，需要模型 key 的测试会跳过" >&2
fi

_hua_git_name="$(git config user.name 2>/dev/null || true)"
case "$_hua_git_name" in
  "$_hua_role"-*) ;;
  *) echo "警告：当前克隆的 git user.name 是 '$_hua_git_name'，应为 '$_hua_role-<名字>'（见 12 §2）" >&2 ;;
esac

echo "已加载 $_hua_role：HUA_HOME=$HUA_HOME，端口段 ${_hua_port_base}–$((_hua_port_base + 99))"
unset _hua_role _hua_port_base _hua_env_file _hua_git_name
