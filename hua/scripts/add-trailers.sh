#!/usr/bin/env bash
# prepare-commit-msg 钩子（lefthook 调用）：按分支名与 git user.name 自动补上 Task、Engineer trailer。
# 分支 <角色>/<任务ID>-<简述>，例如 e3/F7a-ids-contracts → Task: F7a；e4/UI-CARDS-1-cards → Task: UI-CARDS-1。
# 已有 trailer 时不改动；不在工程师分支上（如 main）时什么也不做。
set -euo pipefail

msg_file="$1"
source="${2:-}"
case "$source" in merge|squash) exit 0 ;; esac

branch=$(git symbolic-ref --quiet --short HEAD 2>/dev/null || true)
engineer=$(git config user.name || true)
role="${engineer%%-*}"
[[ "$branch" == "${role,,}/"* && "$role" =~ ^E[0-9]+$ ]] || exit 0

# 任务 ID：第一段原样保留，之后只接全大写或数字的段（UI-CARDS-1、GH-36、TOOL-GEN）
IFS=- read -ra parts <<<"${branch#*/}"
task="${parts[0]}"
for part in "${parts[@]:1}"; do
  [[ "$part" =~ ^[A-Z0-9]+$ ]] || break
  task+="-$part"
done
[[ "$task" =~ ^[A-Z] ]] || exit 0

# git 的 --if-exists 按前缀匹配，Engineer-ID 会挡住 Engineer。
trailers=$(git interpret-trailers --parse "$msg_file")
for entry in "Task: $task" "Engineer: $engineer"; do
  if ! grep -qi "^${entry%%:*}:" <<<"$trailers"; then
    git interpret-trailers --in-place --if-exists add --trailer "$entry" "$msg_file"
  fi
done
