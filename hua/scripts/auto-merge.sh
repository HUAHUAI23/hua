#!/usr/bin/env bash
# 自动 squash 合并已经满足全部条件的 PR（由 notify-engineer.sh keepalive 每轮调用，也可手动运行）。
# 合并的决定由审查人的 /approve 做出（方向性路径还要 B0 的 /approve，由 review-gate 检查）；本脚本只负责执行。
# 条件（全部满足才合并）：
#   1. 非草稿，没有冲突，分支包含当前 main，或在本次批准下同步过且距同步不超过 24 小时；
#   2. 最新提交上 commit-check、review-gate 和本轮 ci 汇总均成功，触发的桌面打包满足放行条件；
#   3. 交叉审查人的 /approve 或作者的 /approve self 晚于最新提交（批准覆盖了最新代码）。
#      自动同步 main 且文件树与预期一致时保留原批准，自审还需核对同步父提交与 GitHub 签名。
# 最终提交信息：PR 标题 (#号) + Task、Engineer、Reviewed-by。
set -uo pipefail

repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null) || exit 0
dry_run="${DRY_RUN:-0}"
state="$HOME/pro/hua-mina/.hua-dispatch"
mkdir -p "$state" || exit 1
exec 9>"$state/auto-merge.lock" || exit 1
flock -n 9 || exit 0
fields=number,title,body,baseRefName,headRefOid,mergeable,mergeStateStatus,comments,commits,author,closingIssuesReferences
check_base() { python3 -B "$(dirname "$0")/dispatch/rebase.py" "$reviewer" "$engineer" <<<"$pr"; }

self_issue() {
  local current
  current=$(gh issue view "$1" --json labels,title) || return 1
  jq -e --arg task "$task" '(.title | startswith("[" + $task + "]")) and
    ([.labels[].name] | index("review/self") != null and index("review/cross") == null)' \
    <<<"$current" >/dev/null
}

# merge-first 写入 PR 号后，该 PR 打开期间只处理它，避免其他合并使它反复冲突。PR 关闭后自动失效。
first=$(tr -dc 0-9 2>/dev/null <<<"$(cat "$state/merge-first" 2>/dev/null)")
if [ -n "$first" ] && [ -z "${HUA_MERGE_ONLY_PR:-}" ] &&
  [ "$(gh pr view "$first" --json state --jq .state 2>/dev/null)" = OPEN ]; then HUA_MERGE_ONLY_PR=$first; fi

# 每轮只合并一个，先处理最早开的 PR。否则旧 PR 总被新 PR 抢先，反复产生冲突。
for n in $(gh pr list --state open --json number,isDraft --jq 'sort_by(.number)[] | select(.isDraft | not) | .number' 2>/dev/null); do
  if [ -n "${HUA_MERGE_ONLY_PR:-}" ] && [ "$n" != "$HUA_MERGE_ONLY_PR" ]; then continue; fi
  pr=$(gh pr view "$n" --json "$fields" 2>/dev/null) || continue
  # main 刚有新提交时 GitHub 会重新计算，先返回 UNKNOWN：稍等后再查一次
  if [ "$(jq -r .mergeable <<<"$pr")" = UNKNOWN ]; then
    sleep 5
    pr=$(gh pr view "$n" --json "$fields" 2>/dev/null) || continue
  fi
  sha=$(jq -er .headRefOid <<<"$pr") || continue
  [ "$(jq -r .baseRefName <<<"$pr")" = main ] || continue

  field() { jq -r --arg k "$1" '.body // "" | capture("(?m)^" + $k + ":\\s*(?<v>\\S+)").v? // ""' <<<"$pr"; }
  task=$(field Task); engineer=$(field Engineer); reviewer=$(field Reviewed-by)
  [ -n "$task" ] && [ -n "$engineer" ] && [ -n "$reviewer" ] || continue

  [ "$reviewer" != self ] && [ "$reviewer" != "$engineer" ] || continue
  issue=$(jq -r '[.closingIssuesReferences[]?.number] | select(length == 1) | first' <<<"$pr")
  # 冲突可能阻止 pull_request 工作流启动，提醒作者不能依赖检查结果。
  case "$(jq -r '.mergeStateStatus + "/" + .mergeable' <<<"$pr")" in
    DIRTY/*|*/CONFLICTING)
      if [ -n "$issue" ] && self_issue "$issue"; then reviewer=self; fi
      check_base
      continue ;;
    */MERGEABLE) ;;
    *) continue ;;
  esac
  gate=$(gh api "repos/$repo/commits/$sha/status" --jq '[.statuses[] | select(.context == "review-gate")][0] | select(.state == "success") | .description' 2>/dev/null) || continue
  [ -n "$gate" ] || continue
  if [[ "$gate" == self* ]]; then
    [ -n "$issue" ] && [ "$gate" = "self PR #$n issue #$issue" ] && self_issue "$issue" || continue
    reviewer=self
  fi
  runs=$(gh api "repos/$repo/commits/$sha/check-runs?per_page=100" --paginate 2>/dev/null |
    jq -cs '{total_count: .[0].total_count, check_runs: [.[].check_runs[]]}') || continue
  latest() { jq -r --arg n "$1" '[.check_runs[] | select(.name == $n)] | sort_by(.started_at) | last | if . == null then "" else (.conclusion // .status) end' <<<"$runs"; }
  [ "$(latest commit-check)" = success ] || continue
  # 旧基线的构建失败不能阻止同步 main。更新后由下一轮重新查询新提交的全部检查。
  check_base || continue
  packages=$(python3 -B "$(dirname "$0")/dispatch/desktop_checks.py" "$sha" <<<"$runs") || continue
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

  title=$(jq -r .title <<<"$pr")
  body=$(printf 'Task: %s\nEngineer: %s\nReviewed-by: %s' "$task" "$engineer" "$reviewer")
  if [ "$dry_run" = 1 ]; then echo "可合并 #$n $title"; continue; fi
  if gh pr merge "$n" --match-head-commit "$sha" --squash --subject "$title (#$n)" --body "$body" >/dev/null 2>&1; then
    gh pr comment "$n" --body "已自动合并：审查人 $reviewer 的批准覆盖最新提交，${packages:-检查全部通过}（hua/scripts/auto-merge.sh）。" >/dev/null 2>&1
    echo "已合并 #$n $title"
  else
    echo "合并失败 #$n $title"
  fi
  break
done
