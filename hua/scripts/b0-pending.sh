#!/usr/bin/env bash
# 列出等待 B0 处理的事项，每行一项：「<键> <说明>」。键在事项有新进展时才会变化，供 keepalive 去重。
#   - 带 b0 标签的打开 Issue（B0 答复后移除标签）；键含最后一条评论时间。
#   - 修改了 .github/review-rules.yml 中路径的非草稿 PR，且 B0 还没有对最新状态表态：
#     与 review-gate 一致：最后一次 /changes（任何人）之后没有 B0 的 /approve；
#     B0 自己最后 /changes 且之后没有新提交时视为等作者修改，不提醒。键含最新提交时间。
#   - main 最近一次完成的 hua-full-checks 失败（main 坏了会挡住所有 PR 的 ci）；键是这段失败之前最后一次成功的运行 id，
#     同一段失败只提醒一次，恢复成功后再失败才会再提醒。
# 查询失败时不输出任何内容，keepalive 下一轮再试。
set -uo pipefail
cd "$(dirname "$0")/../.."

mapfile -t rules < <(sed 's/#.*//' .github/review-rules.yml | sed -n 's/^[[:space:]]*- //p' | sed 's/[[:space:]]*$//')

timeout 20 gh issue list --label b0 --state open --json number,title,updatedAt \
  --jq '.[] | "issue#\(.number)@\(.updatedAt) b0 Issue #\(.number) \(.title)"' 2>/dev/null

timeout 20 gh run list --branch main --workflow hua-full-checks.yml --limit 100 --json databaseId,conclusion,headSha \
  --jq '[.[] | select(.conclusion != "" and .conclusion != null)] as $done
        | if ($done | length) > 0 and $done[0].conclusion == "failure"
          then ([$done[] | select(.conclusion == "success")] | first) as $ok
               | "main-red-after#\($ok.databaseId // "none") main 的 hua-full-checks 失败（最新 \($done[0].headSha[0:8])，上次通过 \($ok.headSha[0:8] // "不在最近 100 次内")），所有 PR 的 ci 会受影响"
          else empty end' 2>/dev/null

prs=$(timeout 20 gh pr list --state open --json number,title,isDraft,files,changedFiles,commits,comments 2>/dev/null) || exit 0
# gh pr list 每个 PR 最多列出 100 个文件，超出时用分页接口补全，否则会漏掉排在后面的敏感路径。
for n in $(jq -r '.[] | select(.changedFiles > (.files | length)) | .number' <<<"$prs"); do
  paths=$(timeout 30 gh api --paginate "repos/{owner}/{repo}/pulls/$n/files?per_page=100" --jq '.[].filename' 2>/dev/null) || exit 0
  prs=$(jq --argjson n "$n" --argjson paths "$(jq -R . <<<"$paths" | jq -s 'map({path: .})')" \
    'map(if .number == $n then .files = $paths else . end)' <<<"$prs")
done
jq -r --argjson rules "$(printf '%s\n' "${rules[@]}" | jq -R . | jq -s .)" '
  .[] | select(.isDraft | not)
  | select(any(.files[].path; . as $f | any($rules[]; . as $r | $f | startswith($r))))
  | (.commits[-1].committedDate) as $head
  | [.comments[] | select(.body | test("^/(approve|changes)\\s+\\S")) | {at: .createdAt, v: (.body | capture("^/(?<v>approve|changes)\\s+(?<who>\\S+)") )}] as $vs
  | ([$vs[] | select(.v.v == "changes")] | last) as $lastChanges
  | select(any($vs[]; .v.v == "approve" and (.v.who | startswith("B0-")) and .at > ($lastChanges.at // "")) | not)
  | select(($lastChanges != null and ($lastChanges.v.who | startswith("B0-")) and $head <= $lastChanges.at) | not)
  | "pr#\(.number)@\($head) 需要 B0 审查的 PR #\(.number) \(.title)"
' <<<"$prs"
