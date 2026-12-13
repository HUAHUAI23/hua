#!/usr/bin/env bash
# 列出等待 B0 处理的事项，每行一项：「<键> <说明>」。键在事项有新进展时才会变化，供 keepalive 去重。
#   - 带 b0 标签的打开 Issue（B0 答复后移除标签）；键含最后一条评论时间。
#   - 修改了 .github/review-rules.yml 中路径的非草稿 PR，且 B0 还没有对最新状态表态：
#     从未有 B0 的 /approve 或 /changes，或 B0 最后一次是 /changes 且之后有新提交。键含最新提交时间。
#   - main 最近一次 hua-full-checks 失败（main 坏了会挡住所有 PR 的 ci）；键含运行 id。
# 查询失败时不输出任何内容，keepalive 下一轮再试。
set -uo pipefail
cd "$(dirname "$0")/../.."

mapfile -t rules < <(sed 's/#.*//' .github/review-rules.yml | sed -n 's/^[[:space:]]*- //p' | sed 's/[[:space:]]*$//')

timeout 20 gh issue list --label b0 --state open --json number,title,updatedAt \
  --jq '.[] | "issue#\(.number)@\(.updatedAt) b0 Issue #\(.number) \(.title)"' 2>/dev/null

timeout 20 gh run list --branch main --workflow hua-full-checks.yml --limit 1 --json databaseId,conclusion,headSha \
  --jq '.[] | select(.conclusion == "failure") | "main-red#\(.databaseId) main 的 hua-full-checks 失败（\(.headSha[0:8])），所有 PR 的 ci 会受影响"' 2>/dev/null

prs=$(timeout 20 gh pr list --state open --json number,title,isDraft,files,commits,comments 2>/dev/null) || exit 0
jq -r --argjson rules "$(printf '%s\n' "${rules[@]}" | jq -R . | jq -s .)" '
  .[] | select(.isDraft | not)
  | select(any(.files[].path; . as $f | any($rules[]; . as $r | $f | startswith($r))))
  | (.commits[-1].committedDate) as $head
  | ([.comments[] | select(.body | test("^/(approve|changes)\\s+B0-")) | {at: .createdAt, v: (.body | capture("^/(?<v>approve|changes)").v)}] | last) as $b0
  | select($b0 == null or ($b0.v == "changes" and $head > $b0.at))
  | "pr#\(.number)@\($head) 需要 B0 审查的 PR #\(.number) \(.title)"
' <<<"$prs"
