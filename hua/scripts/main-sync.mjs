/** 提交检查与自审门禁共用的 main 同步校验。 */
import { execFileSync, spawnSync } from 'node:child_process'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

/**
 * 只信任 GitHub 验签的 web-flow 无冲突合并。提交者姓名和邮箱可以自行填写。
 * @param base main 的提交。
 * @param sha 待检查提交。
 * @param parents 按 Git 顺序排列的父提交。
 * @returns 有效同步前的 PR 提交，其他情况返回 undefined。
 */
export function mainSyncParent(base, sha, parents) {
  if (parents.length !== 2) return
  const mainIndex = parents.findIndex(parent => spawnSync('git', ['merge-base', '--is-ancestor', parent, base]).status === 0)
  if (mainIndex === -1) return

  const merge = spawnSync('git', ['merge-tree', '--write-tree', ...parents], { encoding: 'utf8' })
  if (merge.status !== 0 || merge.stdout.trim() !== git('rev-parse', `${sha}^{tree}`).trim()) return

  const verification = spawnSync('gh', [
    'api', `repos/{owner}/{repo}/commits/${sha}`,
    '--jq', '.committer.login == "web-flow" and .commit.verification.verified == true',
  ], { encoding: 'utf8' })
  if (verification.status === 0 && verification.stdout.trim() === 'true') return parents[1 - mainIndex]
}

/**
 * 连续同步只跳过已验证的合并。遇到普通提交或无法验证的合并即停止。
 * @param base main 的提交。
 * @param head 当前 PR 提交。
 * @returns 自审必须晚于的提交时间（毫秒）。
 */
export function reviewTime(base, head) {
  const shallow = git('rev-parse', '--is-shallow-repository') === 'true'
  git('fetch', '--quiet', '--no-tags', ...(shallow ? ['--unshallow'] : []), 'origin', base, head)
  let sha = head
  for (;;) {
    const [time, ...parents] = git('show', '-s', '--format=%ct %P', sha).split(' ')
    const previous = mainSyncParent(base, sha, parents)
    if (!previous) return Number(time) * 1000
    sha = previous
  }
}
