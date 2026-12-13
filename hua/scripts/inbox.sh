#!/usr/bin/env bash
# 列出与某位工程师有关、需要他现在处理的 PR：待他审查、待他合并、他自己的 PR 被退回或检查失败。
# 用法：hua/scripts/inbox.sh [E1|E2|E3|E4]（默认取 git user.name 的前缀）
# 每次提交后由 lefthook 的 post-commit 自动运行；联网失败或超时时静默退出，不影响提交。
set -uo pipefail

role="${1:-$(git config user.name 2>/dev/null)}"
role="${role%%-*}"
[[ "$role" =~ ^E[0-9]+$ ]] || exit 0

json=$(timeout 10 gh pr list --state open --json number,title,body,isDraft,comments,statusCheckRollup 2>/dev/null) || exit 0

out=$(jq -r --arg r "$role" '
  def field($k): (.body // "") | capture("(?m)^" + $k + ":\\s*(?<v>\\S+)").v? // "";
  def verdicts: [.comments[] | (.body | capture("^/(?<kind>approve|changes)\\s+(?<who>\\S+)")?) as $m
                 | select($m) | {kind: $m.kind, who: $m.who, at: .createdAt}];
  # review-gate 的结论是提交状态（context）；同名的 Actions job 只表示脚本运行成功，不能用
  def latest_state($name): ([.statusCheckRollup[] | select(if $name == "review-gate" then .context == $name else .name == $name end)] | last
                            | (.conclusion // .state // "") | ascii_upcase);
  .[] | select(.isDraft | not)
  | (field("Engineer") | startswith($r + "-")) as $mine
  | (field("Reviewed-by") | startswith($r + "-")) as $reviewer
  | (verdicts) as $v
  | ([$v[] | select(.who | startswith($r + "-"))] | last) as $myVerdict
  | ([$v[] | select(.kind == "changes")] | last) as $lastChanges
  | (latest_state("commit-check")) as $cc
  | (latest_state("ci")) as $ci
  | ($myVerdict != null and $myVerdict.kind == "changes"
     and ([.comments[] | select(.createdAt > $myVerdict.at and (.body | test("^/") | not))] | length > 0)) as $replied
  | if $reviewer and ($myVerdict == null or $replied)
      then "待你审查   #\(.number) \(.title)"
    elif $reviewer and $myVerdict.kind == "approve" and latest_state("review-gate") == "SUCCESS" and $cc == "SUCCESS" and ($ci == "" or $ci == "SUCCESS" or $ci == "SKIPPED")
      then "待你合并   #\(.number) \(.title)"
    elif $mine and $lastChanges != null and ([$v[] | select(.kind == "approve" and .at > $lastChanges.at)] | length == 0)
      then "被退回     #\(.number) \(.title)（按 /changes 修改后请求复审）"
    elif $mine and ($cc == "FAILURE" or $ci == "FAILURE")
      then "检查失败   #\(.number) \(.title)"
    else empty end' <<<"$json" 2>/dev/null)

[ -n "$out" ] || exit 0
echo "【待办】$role 有需要先处理的 PR（审查与合并优先于自己的任务）："
sed 's/^/  /' <<<"$out"
