import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'
import { Playback, replay } from '../../../evals/run.ts'
import { generalConfig, host, route, standardConfig } from '../../../packages/agent/presets/tests/host.ts'
import { definition } from '../../../packages/agent/presets/src/index.ts'

it.skipIf(process.platform === 'win32')('Hua 助手用程序去重排序会话目录中的文件', async () => {
  const { ctx, open, home } = await host({ filmServices: true })
  const plugins = definition(generalConfig, standardConfig.plugins).plugins
  expect(plugins.some(row => row.name === '@deepseek-ai/dsh-tool-bash')).toBe(true)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(BashEnvPlugin, { dshHome: home })
  await ctx.plugin(LocalBashExecutor, { timeoutMs: 10_000 })
  const agent = await open('program')
  await agent.ctx.plugin(ToolBash, { enableRunInBackground: false })
  await writeFile(join(home, 'in.txt'), 'b\na\nb\n')
  const adapter = new Playback({
    prompt: '写程序对 in.txt 逐行去重排序，保存为 out.txt。',
    replies: [{ name: 'bash', args: { description: '去重排序', command: "python3 -c \"from pathlib import Path; Path('out.txt').write_text(''.join(sorted(set(Path('in.txt').read_text().splitlines(True)))))\"" } }, '已保存。'],
    tools: ['bash'], errors: [],
  })
  const stop = ctx.llm.registerAdapter([route.provider], adapter)
  try {
    const run = await replay(agent, adapter)
    expect(run.tools).toEqual(['bash'])
    expect(run.errors).toEqual([])
  } finally {
    stop()
  }
  expect(await readFile(join(home, 'out.txt'), 'utf8')).toBe('a\nb\n')
})
