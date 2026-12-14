#!/usr/bin/env bash
# B0 给本机 tmux 中运行的工程师 Codex 会话发消息（见 hua/docs/15-dev-environment.md §4.4）。
# 用法：
#   hua/scripts/notify-engineer.sh status              # 列出 E1–E4 的窗格与是否空闲
#   hua/scripts/notify-engineer.sh <E1|E2|E3|E4|all> "消息"
#   hua/scripts/notify-engineer.sh keepalive [间隔秒=300] [冷却秒=900]
#       常驻循环：会话连续两次检查都空闲时发一条「继续推进」，同一会话在冷却时间内最多一次。
#       E1–E4 共用一个 Codex 账号额度：额度用尽（limited）的会话每 30 分钟只试一次，且每轮最多试一个，
#       额度恢复后逐个唤醒，不会同时唤醒四个再次触顶。请求过快（429）中断的会话（throttled）
#       每轮最多唤醒一个，同一会话 10 分钟内最多一次；四个会话都是 throttled 时每 15 分钟只试探一个。
#       每轮还会运行 hua/scripts/auto-merge.sh，合并已满足全部条件的 PR；
#       并运行 hua/scripts/b0-pending.sh，把新出现的 B0 待办追加到 $HUA_LOG_DIR/b0-alerts.log，
#       B0 的 Claude 会话监视这个文件，收到后立即处理，不必等 30 分钟巡检。
#       在独立的 tmux 会话中运行（日志放在仓库外的 $HUA_LOG_DIR，默认 ~/pro/hua-mina/.hua-logs）：
#       tmux new-session -d -s hua-keepalive 'hua/scripts/notify-engineer.sh keepalive 2>&1 | tee -a ~/pro/hua-mina/.hua-logs/keepalive.log'
# 按窗格的当前目录（~/pro/hua-mina/E?/hua）找会话，不依赖 tmux 会话编号。
# 空闲的会话直接发送；正在工作的会话按 Tab 排队（Codex 的 queued follow-up），当前回合结束后才处理，不打断。
# keepalive 的通用督促只发给空闲会话，不排队。
set -euo pipefail

root="${HUA_MINA_ROOT:-$HOME/pro/hua-mina}"
log_dir="${HUA_LOG_DIR:-$root/.hua-logs}"

# 输出唯一匹配的窗格 id；没有匹配输出空，多个匹配输出 ambiguous（不发送）。
pane_of() {
  local panes
  panes=$(tmux list-panes -a -F '#{pane_id} #{pane_current_command} #{pane_current_path}' 2>/dev/null \
    | awk -v dir="$root/$1/hua" '$2 == "codex" && $3 == dir { print $1 }')
  case $(grep -c . <<<"$panes") in
    0) ;;
    1) echo "$panes" ;;
    *) echo ambiguous ;;
  esac
}

# busy：正在工作；limited：账号额度用尽；throttled：上一回合因请求过快（429）中断，输入框为空；
# idle：输入框为空；unknown：其他界面（不发送）。
state_of() {
  local screen
  screen=$(tmux capture-pane -p -t "$1" | grep -v '^[[:space:]]*$' | tail -8)
  # 排队的消息会把状态行挤出最后 8 行，busy 多看几行
  if tmux capture-pane -p -t "$1" | grep -v '^[[:space:]]*$' | tail -20 | grep -qi 'esc to interrupt'; then echo busy
  elif grep -qiE 'usage limit|try again at' <<<"$screen"; then echo limited
  elif grep -q '429 Too Many Requests' <<<"$screen" && grep -q 'Ask Codex to do anything' <<<"$screen"; then echo throttled
  elif grep -q 'Ask Codex to do anything' <<<"$screen"; then echo idle
  else echo unknown
  fi
}

# 发送一行消息并确认提交。输入框里出现占位文字「Ask Codex…」或会话进入 busy 即视为已提交；
# 只有确认文字仍留在输入框（占位文字不在、也不 busy）时才补按一次回车，不会重复提交。
# 给正在工作的会话排队一条消息：输入后按 Tab，出现「Queued follow-up inputs」即视为成功。
queue_to() {
  local pane="$1" text="$2"
  tmux send-keys -t "$pane" -l "$text"
  sleep 2
  tmux send-keys -t "$pane" Tab
  sleep 3
  local screen; screen=$(tmux capture-pane -p -t "$pane")
  # 只有输入框已清空（占位文字回来）且消息出现在排队列表里，才算排队成功；
  # 只看「Queued follow-up inputs」会被之前排队的消息误判
  if grep -q '› Ask Codex to do anything' <<<"$screen" && grep -qF -- "${text:0:24}" <<<"$screen"; then
    echo "已排队，当前回合结束后处理"
  else echo "排队状态不明（文字可能仍在输入框），请人工确认"; fi
}

send_to() {
  local pane="$1" text="$2" state
  tmux send-keys -t "$pane" -l "$text"
  sleep 2   # Codex 把快速连续的输入当作粘贴，紧跟的回车会被吞掉
  tmux send-keys -t "$pane" Enter
  for attempt in 1 2; do
    sleep 3
    state=$(state_of "$pane")
    case $state in
      busy) echo "已提交，开始工作"; return ;;
      idle|limited) echo "已提交（$state）"; return ;;
    esac
    [ "$attempt" = 1 ] && tmux send-keys -t "$pane" Enter   # 文字仍在输入框中
  done
  echo "状态不明（$state），请人工确认"
}

roles() { if [ "$1" = all ]; then echo E1 E2 E3 E4; else echo "$1"; fi; }

case "${1:-}" in
  status)
    for role in E1 E2 E3 E4; do
      pane=$(pane_of "$role")
      if [ -z "$pane" ]; then echo "$role: 没有找到 Codex 会话"
      elif [ "$pane" = ambiguous ]; then echo "$role: 找到多个 Codex 会话"
      else echo "$role: $pane $(state_of "$pane")"; fi
    done
    ;;
  E1|E2|E3|E4|all)
    message="${2:?缺少消息}"
    message=${message//$'\n'/ }   # Codex 输入框中回车即发送，换行改为空格
    message=${message//@/＠}        # 「@」会弹出文件引用选择框并吞掉随后的 Tab/回车，换成全角
    for role in $(roles "$1"); do
      pane=$(pane_of "$role")
      if [ -z "$pane" ]; then echo "$role: 没有找到 Codex 会话，未发送"; continue; fi
      if [ "$pane" = ambiguous ]; then echo "$role: 找到多个 Codex 会话，未发送"; continue; fi
      state=$(state_of "$pane")
      # 额度用尽的会话只在 FORCE_LIMITED=1（keepalive 额度恢复重试）时发送
      if [ "$state" = busy ]; then echo "$role: $(queue_to "$pane" "【B0 通知】$message")"; continue; fi
      if [ "$state" != idle ] && [ "$state" != throttled ] && ! { [ "$state" = limited ] && [ "${FORCE_LIMITED:-0}" = 1 ]; }; then
        echo "$role: 会话状态为 $state，未发送"; continue
      fi
      echo "$role: $(send_to "$pane" "【B0 通知】$message")"
    done
    ;;
  keepalive)
    interval="${2:-300}"; cooldown="${3:-900}"
    continue_msg='继续推进：先 git fetch，查看带你 owner 标签的最新通知 Issue，处理你 PR 上的评论和请你审查的 PR（审查优先），然后做 07-backlog 中下一个属于你的任务；没有可做的任务就在 b0 Issue 中说明。'
    declare -A idle_seen last_sent b0_seen
    mkdir -p "$log_dir"; touch "$log_dir/b0-seen"
    while read -r key; do [ -n "$key" ] && b0_seen[$key]=1; done <"$log_dir/b0-seen"   # 重启后不重复提醒
    echo "keepalive 启动：每 ${interval} 秒检查一次，连续两次空闲就督促，同一会话冷却 ${cooldown} 秒。Ctrl+b d 退出查看（不会停止）。"
    while true; do
      now=$(date +%s); line=""; limited_tried=0; throttled_tried=0
      # 四个会话都 429 说明是账号或代理层面的限流：改为每 15 分钟只试探一个，不必每轮都撞
      all_throttled=1
      for role in E1 E2 E3 E4; do
        p=$(pane_of "$role"); { [ -n "$p" ] && [ "$p" != ambiguous ] && [ "$(state_of "$p")" = throttled ]; } || all_throttled=0
      done
      if [ "$all_throttled" = 1 ] && [ $(( now - ${last_probe:-0} )) -lt 900 ]; then throttled_tried=1; fi
      # 轮流试探：只让最久没被唤醒的会话参与本轮，避免总是唤醒排在最前的 E1
      probe_role=""; oldest=$now
      for role in E1 E2 E3 E4; do
        if [ "${last_sent[$role]:-0}" -lt "$oldest" ]; then oldest=${last_sent[$role]:-0}; probe_role=$role; fi
      done
      for role in E1 E2 E3 E4; do
        pane=$(pane_of "$role")
        if [ -z "$pane" ]; then state=无会话; elif [ "$pane" = ambiguous ]; then state=多个会话; else state=$(state_of "$pane"); fi
        line+="$role=$state  "
        case $state in
          idle)
            idle_seen[$role]=$(( ${idle_seen[$role]:-0} + 1 ))
            if [ "${idle_seen[$role]}" -ge 2 ] && [ $(( now - ${last_sent[$role]:-0} )) -ge "$cooldown" ]; then
              line+="→ $("$0" "$role" "$continue_msg")  "
              last_sent[$role]=$now; idle_seen[$role]=0
            fi ;;
          throttled)
            # 共用账号请求过快：每轮最多唤醒一个，同一会话 10 分钟内最多一次，避免同时唤醒再次触发 429
            idle_seen[$role]=0
            if [ "$throttled_tried" = 0 ] && [ "$role" = "$probe_role" ] && [ $(( now - ${last_sent[$role]:-0} )) -ge 600 ]; then
              line+="→ 429 后唤醒 $("$0" "$role" "$continue_msg")  "
              last_sent[$role]=$now; throttled_tried=1; last_probe=$now
            fi ;;
          limited)
            idle_seen[$role]=0
            if [ "$limited_tried" = 0 ] && [ $(( now - ${last_sent[$role]:-0} )) -ge 1800 ]; then
              line+="→ 试探额度 $(FORCE_LIMITED=1 "$0" "$role" "$continue_msg")  "
              last_sent[$role]=$now; limited_tried=1
            fi ;;
          *) idle_seen[$role]=0 ;;
        esac
      done
      merged=$("$(dirname "$0")/auto-merge.sh" 2>/dev/null | tr '\n' ' ')
      [ -n "$merged" ] && line+="| $merged"
      b0_new=0
      while read -r key desc; do
        [ -z "$key" ] && continue
        [ -n "${b0_seen[$key]:-}" ] && continue
        b0_seen[$key]=1; b0_new=$((b0_new + 1)); echo "$key" >>"$log_dir/b0-seen"
        echo "$(date '+%F %H:%M:%S') B0 待办：$desc" >>"$log_dir/b0-alerts.log"
      done < <("$(dirname "$0")/b0-pending.sh")
      [ "$b0_new" -gt 0 ] && line+="| B0 待办 +$b0_new"
      echo "$(date +%H:%M:%S)  $line"
      sleep "$interval"
    done
    ;;
  *)
    echo "用法：$0 status | keepalive [间隔秒] [冷却秒] | <E1|E2|E3|E4|all> \"消息\"" >&2
    exit 2
    ;;
esac
