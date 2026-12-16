#!/usr/bin/env bash
# 自动 squash 合并已经满足全部条件的 PR（由 notify-engineer.sh keepalive 每轮调用，也可手动运行）。
# 合并的决定由审查人的 /approve 做出（方向性路径还要 B0 的 /approve，由 review-gate 检查）；本脚本只负责执行。
# 条件（全部满足才合并）：
#   1. 非草稿，没有冲突；
#   2. 最新提交上 commit-check 成功、review-gate 成功；ci 如果运行了必须成功，还在运行就等；
#   3. Reviewed-by 指定的审查人的 /approve 晚于最新提交（批准覆盖了最新代码）。
#      批准之后又有推送的 PR 不自动合并，由审查人看过新增提交后手动合并。
# 最终提交信息：PR 标题 (#号) + Task、Engineer、Reviewed-by。
set -uo pipefail

repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null) || exit 0
dry_run="${DRY_RUN:-0}"

for n in $(gh pr list --state open --json number,isDraft --jq '.[] | select(.isDraft | not) | .number' 2>/dev/null); do
  if [ -n "${HUA_MERGE_ONLY_PR:-}" ] && [ "$n" != "$HUA_MERGE_ONLY_PR" ]; then continue; fi
  pr=$(gh pr view "$n" --json title,body,headRefOid,mergeable,comments,commits 2>/dev/null) || continue
  sha=$(jq -r .headRefOid <<<"$pr")
  # main 刚有新提交时 GitHub 会重新计算，先返回 UNKNOWN：稍等后再查一次
  if [ "$(jq -r .mergeable <<<"$pr")" = UNKNOWN ]; then
    sleep 5
    pr=$(gh pr view "$n" --json title,body,headRefOid,mergeable,comments,commits 2>/dev/null) || continue
  fi
  [ "$(jq -r .mergeable <<<"$pr")" = MERGEABLE ] || continue

  field() { jq -r --arg k "$1" '.body // "" | capture("(?m)^" + $k + ":\\s*(?<v>\\S+)").v? // ""' <<<"$pr"; }
  task=$(field Task); engineer=$(field Engineer); reviewer=$(field Reviewed-by)
  [ -n "$task" ] && [ -n "$engineer" ] && [ -n "$reviewer" ] || continue

  gate=$(gh api "repos/$repo/commits/$sha/status" --jq '[.statuses[] | select(.context == "review-gate")][0].state' 2>/dev/null)
  [ "$gate" = success ] || continue
  runs=$(gh api "repos/$repo/commits/$sha/check-runs?per_page=100" 2>/dev/null) || continue
  latest() { jq -r --arg n "$1" '[.check_runs[] | select(.name == $n)] | sort_by(.started_at) | last | if . == null then "" else (.conclusion // .status) end' <<<"$runs"; }
  [ "$(latest commit-check)" = success ] || continue
  # ci 在构建和分片测试结束后才出现，必须等本轮构建对应的汇总。
  jq -e '
    [.check_runs[] | select(.name == "ci-build" and .conclusion != "skipped")] as $builds
    | ($builds | sort_by(.started_at) | last) as $build
    | ($build == null or (
        ($builds | all(.status == "completed")) and $build.conclusion == "success" and
        any(.check_runs[]; .name == "ci" and .conclusion == "success" and .started_at >= $build.completed_at)
      ))
  ' <<<"$runs" >/dev/null || continue
  ci_active=$(jq '[.check_runs[] | select(.name == "ci" and .status != "completed")] | length' <<<"$runs")
  ci_done=$(jq -r '[.check_runs[] | select(.name == "ci" and .status == "completed" and .conclusion != "skipped")] | sort_by(.started_at) | last | .conclusion // ""' <<<"$runs")
  [ "$ci_active" = 0 ] || continue
  [ -z "$ci_done" ] || [ "$ci_done" = success ] || continue

  head_at=$(jq -r '.commits | last | .committedDate' <<<"$pr")
  approved=$(jq -r --arg who "$reviewer" --arg since "$head_at" '
    ([.comments[] | select(.body | test("^/changes\\s"))] | last | .createdAt // "") as $changes
    | [.comments[] | select((.body | test("^/approve\\s+" + $who + "(\\s|$)")) and .createdAt > $since and .createdAt > $changes)] | length' <<<"$pr")
  [ "$approved" -gt 0 ] || continue

  title=$(jq -r .title <<<"$pr")
  body=$(printf 'Task: %s\nEngineer: %s\nReviewed-by: %s' "$task" "$engineer" "$reviewer")
  if [ "$dry_run" = 1 ]; then echo "可合并 #$n $title"; continue; fi
  if gh pr merge "$n" --squash --subject "$title (#$n)" --body "$body" >/dev/null 2>&1; then
    gh pr comment "$n" --body "已自动合并：审查人 $reviewer 的批准覆盖最新提交，检查全部通过（hua/scripts/auto-merge.sh）。" >/dev/null 2>&1
    echo "已合并 #$n $title"
  else
    echo "合并失败 #$n $title"
  fi
done
