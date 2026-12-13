#!/usr/bin/env bash
# B0 给本机 tmux 中运行的工程师 Codex 会话发消息（见 hua/docs/15-dev-environment.md §4.4）。
# 用法：
#   hua/scripts/notify-engineer.sh status              # 列出 E1–E4 的窗格与是否空闲
#   hua/scripts/notify-engineer.sh <E1|E2|E3|E4|all> "消息"
# 按窗格的当前目录（~/pro/hua-mina/E?/hua）找会话，不依赖 tmux 会话编号。
# 只在会话空闲（输入框为空、没有任务在运行）时发送，正在工作的会话会跳过，不打断。
set -euo pipefail

root="${HUA_MINA_ROOT:-$HOME/pro/hua-mina}"

pane_of() {
  tmux list-panes -a -F '#{pane_id} #{pane_current_command} #{pane_current_path}' \
    | awk -v dir="$root/$1/hua" '$2 == "codex" && $3 == dir { print $1; exit }'
}

state_of() {
  local screen
  screen=$(tmux capture-pane -p -t "$1" | grep -v '^[[:space:]]*$' | tail -6)
  if grep -qi 'esc to interrupt' <<<"$screen"; then echo busy
  elif grep -q 'Ask Codex to do anything' <<<"$screen"; then echo idle
  else echo unknown
  fi
}

roles() { if [ "$1" = all ]; then echo E1 E2 E3 E4; else echo "$1"; fi; }

case "${1:-}" in
  status)
    for role in E1 E2 E3 E4; do
      pane=$(pane_of "$role")
      if [ -z "$pane" ]; then echo "$role: 没有找到 Codex 会话"; else echo "$role: $pane $(state_of "$pane")"; fi
    done
    ;;
  E1|E2|E3|E4|all)
    message="${2:?缺少消息}"
    message=${message//$'\n'/ }   # Codex 输入框中回车即发送，换行改为空格
    for role in $(roles "$1"); do
      pane=$(pane_of "$role")
      if [ -z "$pane" ]; then echo "$role: 没有找到 Codex 会话，未发送"; continue; fi
      state=$(state_of "$pane")
      if [ "$state" != idle ]; then echo "$role: 会话状态为 $state，未发送"; continue; fi
      tmux send-keys -t "$pane" -l "【B0 通知】$message"
      # Codex 把快速连续的输入当作粘贴，紧跟的回车会被吞掉：等粘贴结束后再单独回车，未开始工作就补一次。
      sleep 2
      tmux send-keys -t "$pane" Enter
      sleep 3
      if [ "$(state_of "$pane")" != busy ]; then tmux send-keys -t "$pane" Enter; sleep 3; fi
      echo "$role: 已发送（$(state_of "$pane")）"
    done
    ;;
  *)
    echo "用法：$0 status | <E1|E2|E3|E4|all> \"消息\"" >&2
    exit 2
    ;;
esac
