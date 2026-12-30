/** 默认只计输入并检查协议。仅显式指定 --live 和新目录时发送剧本。 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { prepare } from './inputs.ts'
import { scoreAssets, scoreStoryboard } from './score.ts'

const { pairs, calls } = prepare()

function offline() {
  const texts = [
    ...pairs.flatMap(pair => [pair.old, pair.compact]),
    ...calls.map(call => call.user),
  ]
  const counts = z.array(z.number().int().positive()).length(texts.length).parse(JSON.parse(execFileSync('uv', [
    'run', '--no-project', '--with', 'tiktoken==0.12.0', 'python', '-c',
    'import json,sys,tiktoken\nenc=tiktoken.get_encoding("o200k_base")\nprint(json.dumps([len(enc.encode_ordinary(s)) for s in json.load(sys.stdin)]))',
  ], { input: JSON.stringify(texts), encoding: 'utf8' })))
  const tokens = new Map(texts.map((text, i) => [text, counts[i]!]))
  console.log('| 链 | 语言 | 原系统 | 精简系统 |')
  console.log('| --- | --- | ---: | ---: |')
  for (const pair of pairs) {
    console.log(`| ${pair.chain} | ${pair.locale} | ${tokens.get(pair.old)} | ${tokens.get(pair.compact)} |`)
  }
  console.log('\n| 样本 | 链 | 原输入 | 精简输入 |')
  console.log('| --- | --- | ---: | ---: |')
  for (const [i, call] of calls.entries()) {
    if (call.version !== 'old') continue
    const trial = calls[i + 1]!
    assert.equal(call.user, trial.user)
    const user = tokens.get(call.user)!
    console.log(`| ${call.sample.id} | ${call.chain} | ${tokens.get(call.system)! + user} | ${tokens.get(trial.system)! + user} |`)
  }
}

const responseSchema = z.object({
  choices: z.array(z.object({
    message: z.object({ content: z.string().nullable() }),
    finish_reason: z.string(),
  })).length(1),
  usage: z.object({ prompt_tokens: z.number().int().positive() }),
})

async function live(directory: string) {
  const { HUA_EVAL_URL: url, HUA_EVAL_MODEL: model, HUA_EVAL_KEY: key } = z.object({
    HUA_EVAL_URL: z.url({ protocol: /^https$/ }),
    HUA_EVAL_MODEL: z.string().trim().min(1),
    HUA_EVAL_KEY: z.string().trim().min(1),
  }).parse(process.env)
  // 独占目录，避免脚本重启或并发运行时重复提交同一批请求。
  mkdirSync(directory, { mode: 0o700 })
  for (const { sample, chain, version, system, user } of calls) {
    const id = [sample.id, chain, version].join('.')
    const request = {
      model, temperature: 0, max_tokens: 8192,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }
    writeFileSync(join(directory, id + '.request.json'), JSON.stringify(request), { flag: 'wx' })
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(300_000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(request),
    })
    const body = await response.text()
    writeFileSync(join(directory, id + '.response.json'), body, { flag: 'wx' })
    if (!response.ok) throw new Error(`${id} HTTP ${response.status}`)
    const data = responseSchema.parse(JSON.parse(body))
    const choice = data.choices[0]!
    const raw = choice.message.content ?? ''
    const score = chain === 'assets.extract' ? scoreAssets(sample, raw) : scoreStoryboard(sample, raw)
    const row = { id, model, inputTokens: data.usage.prompt_tokens, finish: choice.finish_reason, ...score }
    writeFileSync(join(directory, id + '.score.json'), JSON.stringify(row, null, 2), { flag: 'wx' })
    console.log(JSON.stringify(row))
  }
}

const args = process.argv.slice(2)
if (!args.length) offline()
else if (args.length === 2 && args[0] === '--live' && args[1]?.trim()) await live(args[1])
else throw new Error('用法：run.ts [--live 新结果目录]')
