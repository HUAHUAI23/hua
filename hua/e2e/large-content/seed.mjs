/** 仅在准备数据的 Electron Host 中载入。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { mkdir, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SESSION_FORMAT_VERSION } from '../../../packages/core/session/lib/index.js'
import { AssistantStreamAccumulator } from '../../../packages/llm/llm/lib/types/assistant-stream.js'

export const inject = ['workspaceRegistry', 'canvas', 'sessionPersistence', 'knowledge']

function transcript(index, turns, start) {
  const events = []
  function append(type, data, surface = {}) {
    const seq = events.length
    events.push({ type, seq, time: start + seq * 10, data, ...surface })
  }
  for (let turn = 1; turn <= turns; turn++) {
    const step = 1
    const source = { kind: 'user' }
    append('turn/start', { turn, trigger: { kind: 'message', source } })
    append('step/start', { turn, step })
    append('user/message', {
      id: randomUUID(), role: 'user', source,
      content: [{ type: 'text', text: `港口分镜 ${index}，请描述第 ${turn} 个镜头的景别、光线和机位。` }],
    }, { surfaceOp: 'append' })
    const text = `镜头 ${turn} 定稿 · ${index}\n\n` +
      '远景，沿防波堤向东缓慢推进。清晨的雾气渐渐散开，逆光中显出轮渡的剪影。\n'.repeat(1 + turn % 5)
    const block = { type: 'text', text }
    const stream = new AssistantStreamAccumulator()
    const chunks = [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text },
      { type: 'block-end', index: 0, block },
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    chunks.forEach((chunk, i) => stream.push({ time: start + events.length * 10 - chunks.length + i, chunk }))
    append('assistant/message', {
      turn, step, stream: [...stream.snapshot()],
      message: { id: randomUUID(), role: 'assistant', content: [block], source: { kind: 'model', provider: 'hua-mock', model: 'mock-model' } },
    }, { surfaceOp: 'append' })
    append('step/end', { turn, step })
    append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  return events
}

async function conversations(store, spaces) {
  const initial = await store.list()
  assert.equal(initial.length, 1)
  const now = Date.now()
  let longSession
  for (let i = 299; i > 0; i--) {
    const id = randomUUID()
    const createdAt = now - i * 60_000
    const handle = await store.create({
      version: SESSION_FORMAT_VERSION, id, createdAt, isSeeded: false,
      cwd: spaces[i % spaces.length].path, delegationDepth: 0, agentPreset: 'hua-general',
    })
    try {
      const long = i === 10
      await handle.append(transcript(i, long ? 500 : 1, createdAt))
      if (long) longSession = id
    } finally {
      await handle.close()
    }
  }
  assert.equal((await store.list()).length, 300)
  const reader = await store.open(longSession, 'read')
  try {
    assert.equal((await reader.read()).events.filter(event => event.type === 'turn/end').length, 500)
  } finally {
    await reader.close()
  }
  return longSession
}

async function populate(ctx, home) {
  const [first] = ctx.canvas.workspaces()
  const library = ctx.knowledge.createLibrary({ name: '外景地' })
  ctx.knowledge.reference({ kind: 'workspace', id: first.projectId }, library.id, true)
  const knowledge = join(ctx.knowledge.root, library.id, '知识库')
  await mkdir(knowledge, { recursive: true })
  for (let i = 1; i <= 500; i++) {
    const note = `# 外景地 ${i}\n` + '海港东侧的防波堤在涨潮时封闭，拍摄前确认潮汐表。\n'.repeat(20)
    await writeFile(join(knowledge, `外景地-${i}.md`), note + (i === 500 ? '潮位编号 REL4999 蓝色浮标' : ''))
  }
  assert.equal((await readdir(knowledge)).length, 500)
  for (let i = 1; i < 10; i++) {
    const path = join(home, 'Documents', `片场-${i}`)
    await mkdir(path)
    await ctx.workspaceRegistry.create(path, `片场-${i}`)
  }
  const spaces = ctx.canvas.workspaces()
  assert.equal(spaces.length, 10)
  const longSession = await conversations(ctx.sessionPersistence, spaces)
  for (let i = 59; i >= 0; i--) {
    const { projectId } = spaces[i % spaces.length]
    const { id } = ctx.canvas.create({ projectId, title: `海港画布-${i}` })
    // mina performance-fixture.ts 的 40 列布局，节点通过 Hua 的操作接口创建。
    const nodes = Array.from({ length: i === 0 ? 1000 : 1 }, (_, n) => ({
      op: 'add_node', node: { nodeType: 'text', title: `分镜 ${n}`, text: `第 ${n} 镜，沿海堤平移，画面中出现轮渡。` },
      frame: { position: { x: (n % 40) * 470, y: Math.floor(n / 40) * 320 } },
    }))
    ctx.canvas.apply(id, nodes, { author: 'person', clientId: 'rel-4' })
    assert.equal(ctx.canvas.read(id).nodes.length, nodes.length)
  }
  assert.equal(ctx.canvas.list().length, 60)
  return { longSession, projects: spaces.map(space => space.projectId) }
}

/** 等默认会话完成登记后才造数，临时目录由 withApp 管理。 */
export function apply(ctx) {
  const home = process.env.HUA_HOME
  const control = join(home, 'rel-4')
  ctx.effect(() => {
    let work
    const watcher = watch(control, (_event, name) => {
      if (name !== 'start' || work) return
      watcher.close()
      work = populate(ctx, home)
        .catch(error => ({ error: error.stack ?? String(error) }))
        .then(async result => {
          const path = join(control, 'result.json')
          await writeFile(path + '.tmp', JSON.stringify(result))
          await rename(path + '.tmp', path)
        })
    })
    return async () => {
      watcher.close()
      await work
    }
  }, 'REL-4')
}
