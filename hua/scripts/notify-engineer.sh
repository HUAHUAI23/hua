#!/usr/bin/env bash
# B0 给本机 tmux 中运行的工程师 Codex 会话发消息（见 hua/docs/15-dev-environment.md §4.4）。
# 用法：
#   hua/scripts/notify-engineer.sh status              # 列出 E1–E4 的窗格与是否空闲
#   hua/scripts/notify-engineer.sh <E1|E2|E3|E4|all> "消息"
#   hua/scripts/notify-engineer.sh keepalive [间隔秒=300] [冷却秒=900]
#       常驻循环：会话连续两次检查都空闲时发一条「继续推进」，同一会话在冷却时间内最多一次。
#       在独立的 tmux 会话中运行：tmux new-session -d -s hua-keepalive 'hua/scripts/notify-engineer.sh keepalive'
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
  keepalive)
    interval="${2:-300}"; cooldown="${3:-900}"
    continue_msg='继续推进：先 git fetch，查看带你 owner 标签的最新通知 Issue，处理你 PR 上的评论和请你审查的 PR（审查优先），然后做 07-backlog 中下一个属于你的任务；没有可做的任务就在 b0 Issue 中说明。'
    declare -A idle_seen last_sent
    echo "keepalive 启动：每 ${interval} 秒检查一次，连续两次空闲就督促，同一会话冷却 ${cooldown} 秒。Ctrl+b d 退出查看（不会停止）。"
    while true; do
      now=$(date +%s); line=""
      for role in E1 E2 E3 E4; do
        pane=$(pane_of "$role")
        state=$([ -n "$pane" ] && state_of "$pane" || echo 无会话)
        line+="$role=$state  "
        if [ "$state" != idle ]; then idle_seen[$role]=0; continue; fi
        idle_seen[$role]=$(( ${idle_seen[$role]:-0} + 1 ))
        if [ "${idle_seen[$role]}" -ge 2 ] && [ $(( now - ${last_sent[$role]:-0} )) -ge "$cooldown" ]; then
          line+="→ $("$0" "$role" "$continue_msg")  "
          last_sent[$role]=$now; idle_seen[$role]=0
        fi
      done
      echo "$(date +%H:%M:%S)  $line"
      sleep "$interval"
    done
    ;;
  *)
    echo "用法：$0 status | keepalive [间隔秒] [冷却秒] | <E1|E2|E3|E4|all> \"消息\"" >&2
    exit 2
    ;;
esac
