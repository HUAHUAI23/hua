import { CommanderError } from 'commander'
import { expect, it } from 'vitest'
import { huaRunCommand, wantsJson, type HuaRunOptions } from '../src/command.ts'

function parse(args: readonly string[], tty = true): { options?: HuaRunOptions; error?: string; code?: number } {
  let options: HuaRunOptions | undefined
  let error = ''
  const program = huaRunCommand(value => { options = value }, tty).exitOverride()
    .configureOutput({ writeErr: text => { error += text }, writeOut: text => { error += text } })
  try {
    program.parse([...args], { from: 'user' })
  } catch (cause) {
    if (!(cause instanceof CommanderError)) throw cause
    return { error, code: cause.exitCode }
  }
  return { ...options === undefined ? {} : { options } }
}

it('读取任务和全部选项，未给出的选项不出现', () => {
  expect(parse(['拆分', '剧本.md'])).toEqual({ options: { task: '拆分 剧本.md', allowSpend: false, json: false } })
  expect(parse(['--workspace', '雾港', '--allow-spend', '--json', '--permission-mode', ' workspace-write ', '--approval-policy', 'never', '画图'])).toEqual({
    options: { task: '画图', workspace: '雾港', allowSpend: true, json: true, permissionMode: 'workspace-write', approvalPolicy: 'never' },
  })
})

it('任务来自标准输入时不带任务文字，终端下没有任务则报错', () => {
  const stdin = { options: { allowSpend: false, json: false } }
  expect(parse(['-'])).toEqual(stdin)
  expect(parse([], false)).toEqual(stdin)
  expect(parse([])).toMatchObject({ code: 1, error: expect.stringContaining('缺少任务') as unknown })
})

it.each([
  [['  '], '缺少任务'], [['-', '画图'], '- 只能单独作为任务'], [['--workspace', ' ', '画图'], '--workspace 需要目录'],
  [['--permission-mode', ' ', '画图'], '--permission-mode 需要预设名称'], [['--approval-policy', '随便', '画图'], '随便'], [['--unknown', '画图'], '--unknown'],
])('拒绝有误的参数 %j', (args, message) => {
  const result = parse(args)
  expect(result.options).toBeUndefined()
  expect(result.code).toBe(1)
  expect(result.error).toContain(message)
})

it('帮助说明给出退出码并以 0 结束', () => {
  const { code, error } = parse(['--help'])
  expect(code).toBe(0)
  expect(error).toContain('2 需要确认生成但无法确认')
})

it('只把作为选项出现的 --json 当作 JSON 输出', () => {
  expect(wantsJson(['--workspace', 'a', '--json'])).toBe(true)
  expect(wantsJson(['--workspace', '--json', '画图'])).toBe(false)
  expect(wantsJson(['画图', '--', '--json'])).toBe(false)
  expect(wantsJson([])).toBe(false)
})

it('恢复时不需要输入，继续会话时需要新消息', () => {
  expect(parse(['--resume', '--session-id', 'abc', '--export', '成果'])).toEqual({
    options: { resume: true, sessionId: 'abc', export: '成果', allowSpend: false, json: false },
  })
  expect(parse(['--continue', '接着画']).options).toMatchObject({ continue: true, task: '接着画' })
  expect(wantsJson(['--export', '--json', '--resume'])).toBe(false)
})

it.each([
  ['--resume', '再次提交'], ['--resume', '-'], ['--resume', '--allow-spend'], ['--resume', '--continue'],
  ['--continue', '--session-id', 'a', '继续'], ['--session-id', ' ', '继续'], ['--export', ' ', '继续'],
])('拒绝冲突的操作和空值 %s', (...args) => {
  expect(parse(args)).toMatchObject({ code: 1 })
})
