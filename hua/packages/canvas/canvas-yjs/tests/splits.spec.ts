import { SessionId } from '@deepseek-ai/dsh-session/types'
import { newProjectId } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import { openTestDatabase } from '../../../foundation/db/src/index.ts'
import { CANVAS_MIGRATIONS, CanvasYjsProviderService, Config } from '../src/index.ts'

function setup() {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('canvas', CANVAS_MIGRATIONS)
  const open = () => {
    const provider = new CanvasYjsProviderService(database, Config({}))
    onTestFinished(() => { provider.dispose() })
    return provider
  }
  return { database, open, provider: open() }
}

const origin = { author: 'agent', sessionId: 'split', callId: 'one' } as const
const parts = [{ title: '同名', text: '  雨夜\r\n' }, { title: '同名', text: '清晨🌅\n' }]
const input = { projectId: newProjectId(), sourceKey: 'file', digest: 'digest', parts }

it('重启后按工作区和来源识别批次，更新沿用节点，撤销还原原文，另建彼此独立', () => {
  const { provider, open } = setup()
  const { batchId, canvases } = provider.splitText(input, origin)
  const canvas = open()
  expect(canvas.splitText({ ...input, sourceKey: 'other' }, origin)).toEqual({ status: 'existing', batchId, canvases })
  expect(canvas.splitText({ ...input, projectId: newProjectId() }, { ...origin, callId: 'other' }).status).toBe('created')
  const decision = { batchId, action: 'update' } as const
  const update = { ...input, digest: 'next', parts: parts.toReversed(), decision }
  const changed = canvas.splitText(update, { ...origin, callId: 'two' })
  expect(changed.canvases).toEqual(canvases)
  const first = canvases[0]!.canvasId
  expect(canvas.read(first).nodes[0]?.data).toMatchObject(parts[1]!)
  expect(() => canvas.splitText(update, { ...origin, callId: 'stale' })).toThrow('批次已变化')
  expect(() => canvas.undoSplit(batchId, origin)).toThrow('本会话')
  expect(() => canvas.undoSplit(changed.batchId, { ...origin, sessionId: 'other' })).toThrow('本会话')
  const restarted = open()
  restarted.undoSplit(changed.batchId, { ...origin, callId: 'three' })
  expect(restarted.read(first).nodes[0]?.data).toMatchObject(parts[0]!)
  const copy = restarted.splitText({ ...input, decision: { batchId, action: 'copy' } }, { ...origin, callId: 'copy' })
  expect(copy.canvases).not.toEqual(canvases)
  restarted.undoSplit(batchId, { ...origin, callId: 'four' })
  expect(restarted.list({ projectId: input.projectId }).map(item => item.id).sort()).toEqual(copy.canvases.map(item => item.canvasId).sort())
})

it('后段失败回滚整批，绑定对话或改写正文后不丢失用户内容', () => {
  const { database, provider, open } = setup()
  database.transaction(db => { db.exec(`CREATE TEMP TRIGGER fail_split BEFORE INSERT ON canvas_updates
    WHEN (SELECT count(*) FROM canvas_updates)=1 BEGIN SELECT RAISE(ABORT,'stop'); END`) })
  expect(() => provider.splitText(input, origin)).toThrow('未能保存')
  expect(provider.list()).toEqual([])
  database.transaction(db => { db.exec('DROP TRIGGER fail_split') })
  const { batchId, canvases } = provider.splitText(input, origin)
  const second = canvases[1]!
  provider.bindSession(second.canvasId, SessionId('new-session'))
  expect(() => provider.undoSplit(batchId, origin)).toThrow('已有对话')
  expect(provider.list()).toHaveLength(2)
  provider.transact(second.canvasId, { author: 'person', clientId: 'client' }, [{
    kind: 'write_node', node: { ...provider.read(second.canvasId).nodes[0]!, data: { nodeType: 'text', title: '同名', text: '手改' } },
  }])
  expect(() => provider.splitText({ ...input, parts: parts.toReversed(), decision: { action: 'update', batchId } },
    { ...origin, callId: 'two' })).toThrow('原文节点已改变')
  for (const canvas of [provider, open()]) {
    expect(canvas.read(canvases[0]!.canvasId).nodes[0]?.data).toMatchObject(parts[0]!)
    expect(canvas.read(second.canvasId).nodes[0]?.data).toMatchObject({ text: '手改' })
  }
})
