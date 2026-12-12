#!/usr/bin/env node
// 汇总一段时间内合并到 main 的提交，按工程师与任务分组，输出 Markdown 周报。
// 用法：node weekly-report.mjs [--since "1 week ago"] > hua/docs/reports/2027-W03.md
import { execFileSync } from 'node:child_process'

const i = process.argv.indexOf('--since')
const since = i > 0 ? process.argv[i + 1] : '1 week ago'
const SEP = '\x1f'
const out = execFileSync('git', ['log', 'main', '--first-parent', `--since=${since}`,
  `--format=%h${SEP}%ad${SEP}%s${SEP}%(trailers:key=Task,valueonly,separator=%x2C)${SEP}%(trailers:key=Engineer,valueonly)${SEP}%(trailers:key=Reviewed-by,valueonly)%x1e`,
  '--date=short'], { encoding: 'utf8' })

const byEngineer = new Map()
for (const line of out.split('\x1e').map((s) => s.trim()).filter(Boolean)) {
  const [sha, date, subject, task, engineer, reviewer] = line.split(SEP).map((s) => s.trim())
  const key = engineer || '（未标注）'
  if (!byEngineer.has(key)) byEngineer.set(key, [])
  byEngineer.get(key).push({ sha, date, subject, task: task || '—', reviewer: reviewer || '—' })
}

console.log(`# 周报（${since} 至今）\n`)
for (const [engineer, items] of [...byEngineer].sort()) {
  const tasks = [...new Set(items.map((x) => x.task))].join('、')
  console.log(`## ${engineer}（${items.length} 个提交；任务：${tasks}）\n`)
  console.log('| 日期 | 任务 | 提交 | 审查人 |\n|---|---|---|---|')
  for (const x of items) console.log(`| ${x.date} | ${x.task} | \`${x.sha}\` ${x.subject} | ${x.reviewer} |`)
  console.log()
}
