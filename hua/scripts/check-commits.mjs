#!/usr/bin/env node
// 检查 PR 中的每个提交：格式、Task/Engineer trailer、工程师登记、SSH 签名人、分支前缀。
// 用法：node check-commits.mjs <base-sha> <head-sha> <branch-name>
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const [base, head, branch = ''] = process.argv.slice(2)
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
const TYPES = 'feat|fix|refactor|perf|test|docs|build|ci|chore|revert'
const SUBJECT = new RegExp(`^(${TYPES})(\\([a-z0-9-]+\\))?!?: .+$`)
const TASK = /^(GH-\d+|[A-Z][A-Za-z0-9]*(-[A-Za-z0-9]+)*)$/

// 读取 .github/engineers.yml（只依赖固定格式：每人一个 "- id:" 块，含 active_to）
const active = new Set()
for (const block of readFileSync('.github/engineers.yml', 'utf8').split(/\n\s*- id:\s*/).slice(1)) {
  const id = block.split('\n')[0].trim()
  const to = /active_to:\s*(\S+)/.exec(block)?.[1]
  if (!to || to === 'null') active.add(id)
}

const errors = []
let checked = 0

// 只信任 GitHub 对该 SHA 的验证结果，提交者姓名和邮箱可以自行填写。
function isMainSync(sha, parents) {
  if (parents.length !== 2 || (process.env.GITHUB_BASE_REF && process.env.GITHUB_BASE_REF !== 'main')) return false
  if (!parents.some(parent => spawnSync('git', ['merge-base', '--is-ancestor', parent, base]).status === 0)) return false

  const merge = spawnSync('git', ['merge-tree', '--write-tree', ...parents], { encoding: 'utf8' })
  if (merge.status !== 0 || merge.stdout.trim() !== git('rev-parse', `${sha}^{tree}`).trim()) return false

  const verification = spawnSync('gh', [
    'api', `repos/{owner}/{repo}/commits/${sha}`,
    '--jq', '.committer.login == "web-flow" and .commit.verification.verified == true',
  ], { encoding: 'utf8' })
  return verification.status === 0 && verification.stdout.trim() === 'true'
}

const shas = git('rev-list', '--parents', `${base}..${head}`).trim().split('\n').filter(Boolean)
for (const line of shas) {
  const [sha, ...parents] = line.split(' ')
  checked++
  if (isMainSync(sha, parents)) continue
  const short = sha.slice(0, 8)
  const authorName = git('log', '-1', '--format=%an', sha).trim()

  const subject = git('log', '-1', '--format=%s', sha).trim()
  const trailer = (key) => git('log', '-1', `--format=%(trailers:key=${key},valueonly)`, sha).trim()
  const task = trailer('Task')
  const engineer = trailer('Engineer')

  if (!SUBJECT.test(subject) || [...subject].length > 72) errors.push(`${short} 标题不符合 "<type>(<scope>): <概要>"（≤72 字符）：${subject}`)
  if (!task || !TASK.test(task)) errors.push(`${short} 缺少或格式错误的 Task trailer`)
  if (!engineer) { errors.push(`${short} 缺少 Engineer trailer`); continue }
  if (!active.has(engineer)) errors.push(`${short} Engineer "${engineer}" 未登记或已离任（.github/engineers.yml）`)
  if (authorName !== engineer) errors.push(`${short} 提交作者 ${authorName} 与 Engineer ${engineer} 不一致（检查 git config user.name）`)

  const v = spawnSync('git', ['-c', 'gpg.ssh.allowedSignersFile=.github/allowed_signers', 'verify-commit', sha], { encoding: 'utf8' })
  const signer = /Good "git" signature for (\S+)/.exec(`${v.stdout}\n${v.stderr}`)?.[1]
  if (v.status !== 0 || !signer) errors.push(`${short} 未签名，或签名公钥不在 .github/allowed_signers 中`)
  else if (signer !== engineer) errors.push(`${short} 签名人 ${signer} 与 Engineer ${engineer} 不一致`)

  const role = engineer.split('-')[0].toLowerCase()
  if (!branch.startsWith(`${role}/`)) errors.push(`${short} 分支 ${branch} 的前缀应为 ${role}/`)
}

if (errors.length) {
  console.error(`commit-check 失败（${errors.length} 项）：\n- ` + errors.join('\n- '))
  process.exit(1)
}
console.log(`commit-check 通过：检查了 ${checked} 个提交`)
