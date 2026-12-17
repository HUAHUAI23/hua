#!/usr/bin/env bash
# 自动 squash 合并已经满足全部条件的 PR（由 notify-engineer.sh keepalive 每轮调用，也可手动运行）。
# 合并的决定由审查人的 /approve 做出（方向性路径还要 B0 的 /approve，由 review-gate 检查）；本脚本只负责执行。
# 条件（全部满足才合并）：
#   1. 非草稿，没有冲突，分支包含当前 main；
#   2. 最新提交上 commit-check、review-gate 和本轮 ci 汇总均成功；
#   3. Reviewed-by 指定的审查人的 /approve 晚于最新提交（批准覆盖了最新代码）。
#      批准之后又有推送的 PR 不自动合并，由审查人看过新增提交后手动合并。
# 最终提交信息：PR 标题 (#号) + Task、Engineer、Reviewed-by。
set -uo pipefail

repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null) || exit 0
dry_run="${DRY_RUN:-0}"
state="$HOME/pro/hua-mina/.hua-dispatch"
mkdir -p "$state" || exit 1
exec 9>"$state/auto-merge.lock" || exit 1
flock -n 9 || exit 0
fields=number,title,body,baseRefName,headRefOid,mergeable,mergeStateStatus,comments,commits

for n in $(gh pr list --state open --json number,isDraft --jq '.[] | select(.isDraft | not) | .number' 2>/dev/null); do
  if [ -n "${HUA_MERGE_ONLY_PR:-}" ] && [ "$n" != "$HUA_MERGE_ONLY_PR" ]; then continue; fi
  pr=$(gh pr view "$n" --json "$fields" 2>/dev/null) || continue
  # main 刚有新提交时 GitHub 会重新计算，先返回 UNKNOWN：稍等后再查一次
  if [ "$(jq -r .mergeable <<<"$pr")" = UNKNOWN ]; then
    sleep 5
    pr=$(gh pr view "$n" --json "$fields" 2>/dev/null) || continue
  fi
  sha=$(jq -er .headRefOid <<<"$pr") || continue
  [ "$(jq -r .baseRefName <<<"$pr")" = main ] || continue
  [ "$(jq -r .mergeable <<<"$pr")" = MERGEABLE ] || continue

  field() { jq -r --arg k "$1" '.body // "" | capture("(?m)^" + $k + ":\\s*(?<v>\\S+)").v? // ""' <<<"$pr"; }
  task=$(field Task); engineer=$(field Engineer); reviewer=$(field Reviewed-by)
  [ -n "$task" ] && [ -n "$engineer" ] && [ -n "$reviewer" ] || continue

  gate=$(gh api "repos/$repo/commits/$sha/status" --jq '[.statuses[] | select(.context == "review-gate")][0].state' 2>/dev/null)
  [ "$gate" = success ] || continue
  runs=$(gh api "repos/$repo/commits/$sha/check-runs?per_page=100" 2>/dev/null) || continue
  latest() { jq -r --arg n "$1" '[.check_runs[] | select(.name == $n)] | sort_by(.started_at) | last | if . == null then "" else (.conclusion // .status) end' <<<"$runs"; }
  [ "$(latest commit-check)" = success ] || continue
  # 旧工作流的汇总可能延迟启动。只认最新构建所属的检查套件，同套件重跑时还要排除上次汇总。
  jq -e '
    def checks($name): [.check_runs[] | select(.name == $name and .conclusion != "skipped")];
    def passed: .status == "completed" and .conclusion == "success";
    checks("ci-build") as $builds
    | ($builds | max_by(.started_at, .id)) as $build
    | (checks("ci") | map(select($build == null or .check_suite.id == $build.check_suite.id))) as $summaries
    | ($summaries | max_by(.started_at, .id)) as $ci
    | ($builds + $summaries | all(.status == "completed")) and
      (if $build == null then ($ci | passed)
       else $build.check_suite.id != null and ($build | passed) and ($ci | passed)
            and $ci.started_at >= $build.completed_at
       end)
  ' <<<"$runs" >/dev/null || continue

  head_at=$(jq -r '.commits | last | .committedDate' <<<"$pr")
  approved=$(jq -r --arg who "$reviewer" --arg since "$head_at" '
    ([.comments[] | select(.body | test("^/changes\\s"))] | last | .createdAt // "") as $changes
    | [.comments[] | select((.body | test("^/approve\\s+" + $who + "(\\s|$)")) and .createdAt > $since and .createdAt > $changes)] | length' <<<"$pr")
  [ "$approved" -gt 0 ] || continue

  # 没有启用严格分支保护时，落后的 PR 也可能显示 CLEAN 或 UNSTABLE。
  comparison=$(gh api "repos/$repo/compare/main...$sha?per_page=1") || continue
  [ "$(jq -r .mergeStateStatus <<<"$pr")" != BEHIND ] || continue
  jq -e '.behind_by == 0 and .status == "ahead"' <<<"$comparison" >/dev/null || continue
  title=$(jq -r .title <<<"$pr")
  body=$(printf 'Task: %s\nEngineer: %s\nReviewed-by: %s' "$task" "$engineer" "$reviewer")
  if [ "$dry_run" = 1 ]; then echo "可合并 #$n $title"; continue; fi
  if gh pr merge "$n" --match-head-commit "$sha" --squash --subject "$title (#$n)" --body "$body" >/dev/null 2>&1; then
    gh pr comment "$n" --body "已自动合并：审查人 $reviewer 的批准覆盖最新提交，检查全部通过（hua/scripts/auto-merge.sh）。" >/dev/null 2>&1
    echo "已合并 #$n $title"
  else
    echo "合并失败 #$n $title"
  fi
  break
done
