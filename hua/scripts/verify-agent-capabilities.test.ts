/** Run with the other verify-*.ts scripts in the Hua PR workflow. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { checkCapabilities } from './verify-agent-capabilities.ts'

const tool = '| `read_doc` | 文档 | 是 | `read_doc` | 正文 |'
const read = '| `docs.read` | 已有工具 | `read_doc` | 正文 |'
const watch = '| `docs.watch` | 纯显示状态 | — | 增量通知 |'
const history = '| `docs.history` | 缺工具 | `list_versions` | 历史 |'

function check(ui: string, rows: string[], base = rows, additionalTools: Record<string, string> = {}): string[] {
  const root = mkdtempSync(join(tmpdir(), 'hua-capabilities-'))
  function write(path: string, body: string): void {
    const file = join(root, 'hua', path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, body)
  }
  try {
    write('packages/client/ui-docs/src/client/index.tsx', ui)
    write('packages/agent/tool-docs/src/index.ts', "register({ name: 'read_doc', hua: {} })")
    for (const [path, source] of Object.entries(additionalTools)) write(`packages/agent/${path}`, source)
    for (const [path, name] of [
      ['fs/tool-fs/src/edit.ts', 'edit'],
      ['boot/plugin-manager/src/tools.ts', 'plugin_manager'],
      ['boot/plugin-manager/src/index.ts', 'unrelated'],
    ] as const) {
      const file = join(root, 'packages', path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `register({ name: '${name}' })`)
    }
    write('docs/modules/AGT-CAP.md', [tool, ...rows].join('\n'))
    return checkCapabilities(root, [tool, ...base].join('\n'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('resolves scoped aliases, destructuring, literal keys and streams without counting comments', () => {
  assert.deepEqual(check(`
    // ctx.remote.docs.ignore()
    const remote = scope.remote.docs
    function local(remote) { remote.local() }
    scope.remote.$mount(descriptor)
    scope.remote.$stream({ open: () => remote.watch() })
    const { remote: api } = ctx
    const { docs } = api
    const { read: fetchDoc } = docs
    fetchDoc()
    ctx['remote']?.docs['read']()
    function edit(key: 'read' | 'history') { return ctx.remote.docs[key]() }
  `, [read, watch, history]), [])
})

test('ignores remote event subscriptions but checks Host calls inside listeners', () => {
  const ui = `const remote = ctx.remote
    remote.$on('changed', () => remote.docs.read())
    ctx.remote.$on('updated', refresh)`
  assert.deepEqual(check(ui, [read]), [])
  assert.match(check(ui, []).join('\n'), /未登记 docs.read/u)
  assert.throws(() => check('ctx.remote.$unknown()', []), /无法确定/u)
})

test('checks plugin management against the harness tool entry point', () => {
  const ui = `ctx.remote.pluginManager.listPlugins()
    ctx.remote.pluginManager.setPluginEnabled(id, enabled)`
  const list = '| `pluginManager.listPlugins` | 底座工具 | `plugin_manager` | list_plugins |'
  const change = '| `pluginManager.setPluginEnabled` | 底座工具 | `plugin_manager` | set_plugin |'
  assert.deepEqual(check(ui, [list, change]), [])
  assert.match(check(ui, [list]).join('\n'), /未登记 pluginManager.setPluginEnabled/u)
  assert.match(check(ui, [list, change.replace('plugin_manager', 'unrelated')]).join('\n'), /缺少有效工具.*unrelated/u)
})

test('rejects missing registrations, invalid tools, empty exception reasons and stale rows', () => {
  const ui = 'ctx.remote.docs.read(); ctx.remote.docs.watch()'
  const errors = check(ui, [read.replace('read_doc', 'fake'), watch.replace('增量通知', ''), history])
  assert.match(errors.join('\n'), /缺少有效工具.*fake/u)
  assert.match(errors.join('\n'), /docs.watch.*例外理由/u)
  assert.match(errors.join('\n'), /源码已无 docs.history/u)
  assert.match(check('const d = ctx.remote.docs; d.remove()', []).join('\n'), /未登记 docs.remove/u)
  assert.throws(() => check(ui, [read, watch, read]), /重复登记/u)
  assert.throws(() => check('function run(key: string) { ctx.remote.docs[key]() }', []), /无法确定/u)
})

test('accepts harness tools only under their own category', () => {
  const ui = 'ctx.remote.docs.read()'
  const covered = read.replace('已有工具', '底座工具')
  assert.deepEqual(check(ui, [covered.replace('read_doc', 'edit')]), [])
  assert.match(check(ui, [covered]).join('\n'), /缺少有效工具.*read_doc/u)
  assert.match(check(ui, [read.replace('read_doc', 'edit')]).join('\n'), /缺少有效工具.*edit/u)
})

test('compares gaps by method, including replacement at equal count and reopening a resolved gap', () => {
  const closed = history.replace('缺工具', '已有工具').replace('list_versions', 'read_doc')
  const gap = read.replace('已有工具', '缺工具')
  assert.deepEqual(check('ctx.remote.docs.history()', [closed], [history]), [])
  assert.match(check('ctx.remote.docs.read()', [gap], [history]).join('\n'), /docs.read 不得新增/u)
  assert.match(check('ctx.remote.docs.history()', [history], [closed]).join('\n'), /docs.history 不得新增/u)
})

test('requires the atomicity inventory even for tools without a UI entry point', () => {
  const definition = { 'tool-playbooks/src/index.ts': "instant('list_methods', '方法目录')" }
  assert.match(check('', [], [], definition).join('\n'), /未登记 list_methods/u)
  const row = '| `list_methods` | 工作台 | 是 | `list_methods` | 方法目录 |'
  assert.deepEqual(check('', [row], [], definition), [])
  assert.match(check('', [row]).join('\n'), /源码已无 list_methods/u)
})

test('checks shared agent-kit tools against both inventories', () => {
  const definition = { 'agent-kit/src/tasks.ts': "const tools = [{ name: 'check_task', hua: {} }]" }
  const method = '| `cardTasks.get` | 已有工具 | `check_task` | 任务进度 |'
  const row = '| `check_task` | 任务 | 是 | `check_task` | 任务进度 |'
  assert.match(check('', [], [], definition).join('\n'), /未登记 check_task/u)
  assert.deepEqual(check('ctx.remote.cardTasks.get()', [method, row], [], definition), [])
})
