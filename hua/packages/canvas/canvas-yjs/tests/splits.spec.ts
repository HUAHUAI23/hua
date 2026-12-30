import { readdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { splitDrafts } from '../src/splits.ts'
import { ScriptIdSchema, DocumentIdSchema } from '@hua/contracts'
import { newProjectId, uuidv7 } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import { openTestDatabase } from '../../../foundation/db/src/index.ts'
import { CANVAS_MIGRATIONS, CanvasYjsProviderService, Config } from '../src/index.ts'
import { loadEntries } from '../src/split-storage.ts'

function setup() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('canvas', CANVAS_MIGRATIONS)
  const open = () => {
    const provider = new CanvasYjsProviderService(database, Config({}))
    onTestFinished(() => { provider.dispose() })
    return provider
  }
  return { database, directory: path + '.canvas-splits', open, provider: open() }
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
  expect(provider.splitText(input, origin)).toMatchObject({ status: 'existing', copyOnly: true })
  expect(() => provider.splitText({ ...input, parts: parts.toReversed(), decision: { action: 'update', batchId } },
    { ...origin, callId: 'two' })).toThrow('原文节点已改变')
  for (const canvas of [provider, open()]) {
    expect(canvas.read(canvases[0]!.canvasId).nodes[0]?.data).toMatchObject(parts[0]!)
    expect(canvas.read(second.canvasId).nodes[0]?.data).toMatchObject({ text: '手改' })
  }
})

it('查询和确认均跳过整批删除的副本，最后一张删除后可直接重建', () => {
  const { provider } = setup()
  const first = provider.splitText(input, origin)
  const copy = provider.splitText({ ...input, decision: { batchId: first.batchId, action: 'copy' } }, { ...origin, callId: 'copy' })
  const update = (batchId: string) => provider.splitText({ ...input, decision: { batchId, action: 'update' } }, { ...origin, callId: 'edit' })
  const remove = ({ canvasId, title }: typeof first.canvases[number]) => provider.manage({ action: 'delete', canvasId, title })
  remove(copy.canvases[0]!)
  expect(provider.splitText(input, origin)).toMatchObject({
    status: 'existing', batchId: copy.batchId, canvases: [copy.canvases[1]], copyOnly: true,
  })
  expect(() => update(copy.batchId)).toThrow('另建')
  remove(copy.canvases[1]!)
  expect(() => update(copy.batchId)).toThrow('批次已变化')
  expect(provider.splitText(input, origin)).toEqual({ ...first, status: 'existing' })
  const updated = update(first.batchId)
  expect(updated.status).toBe('updated')
  updated.canvases.forEach(remove)
  expect(provider.splitText(input, { ...origin, callId: 'again' }).status).toBe('created')
})

it('分段数量不符或原文节点消失时保留画布清单，只能另建', () => {
  const { provider } = setup()
  const { batchId, canvases } = provider.splitText(input, origin)
  expect(provider.splitText({ ...input, parts: parts.slice(1) }, origin)).toMatchObject({ copyOnly: true })
  const { canvasId, nodeId, title } = canvases[0]!
  provider.transact(canvasId, { author: 'person', clientId: 'user' }, [{ kind: 'remove_node', nodeId: nodeId! }])
  expect(provider.splitText(input, origin)).toEqual({
    status: 'existing', batchId, canvases: [{ canvasId, title }, canvases[1]], copyOnly: true,
  })
  expect(() => provider.splitText({ ...input, decision: { batchId, action: 'update' } }, origin)).toThrow('另建')
  expect(provider.splitText({ ...input, decision: { batchId, action: 'copy' } }, { ...origin, callId: 'copy' }).status).toBe('created')
  expect(provider.read(canvasId).nodes).toHaveLength(0)
})

it('六万汉字的撤销文件在写入失败时清理，压缩重启后可校验并还原整批', () => {
  const { database, directory, provider, open } = setup()
  const long = { title: '长文', text: '雨夜'.repeat(30_000) + '\r\n🌅' }
  const first = provider.splitText({ ...input, parts: [long, parts[1]!] }, origin)
  const id = first.canvases[0]!.canvasId
  const update = () => provider.splitText({ ...input, decision: { batchId: first.batchId, action: 'update' } },
    { ...origin, callId: 'edit' })
  database.transaction(db => { db.exec("CREATE TEMP TRIGGER fail_record BEFORE INSERT ON canvas_splits BEGIN SELECT RAISE(ABORT,'stop'); END") })
  expect(update).toThrow('未能保存')
  expect(readdirSync(directory)).toEqual([])
  expect(provider.read(id).nodes[0]?.data).toMatchObject(long)
  database.transaction(db => { db.exec('DROP TRIGGER fail_record') })
  const { batchId } = update()
  expect(batchId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-7/u)
  const row = () => database.read(db => db.get('SELECT * FROM canvas_splits WHERE id=?', [batchId]))!
  expect(Buffer.byteLength(String(row().entries))).toBeLessThan(65536)
  expect(row().created_at).toBeGreaterThan(0)
  provider.compact(id)
  provider.dispose()
  const restarted = open()
  const file = join(directory, readdirSync(directory)[0]!)
  const original = readFileSync(file)
  writeFileSync(file, '[]')
  expect(() => restarted.undoSplit(batchId, origin)).toThrow('损坏')
  expect(restarted.read(id).nodes[0]?.data).toMatchObject(parts[0]!)
  writeFileSync(file, original)
  restarted.undoSplit(batchId, origin)
  expect(row().undone).toBe(1)
  expect(Number(row().updated_at)).toBeGreaterThanOrEqual(Number(row().created_at))
  expect(restarted.read(id).nodes[0]?.data).toMatchObject(long)
  expect(restarted.read(first.canvases[1]!.canvasId).nodes[0]?.data).toMatchObject(parts[1]!)
})

it('升级 v9 已有的超限记录时保留原批次 ID 和可撤销内容', () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const unregister = database.registerMigrations('canvas', CANVAS_MIGRATIONS.filter(item => item.version <= 9))
  const original = JSON.stringify([{ previous: { title: '旧稿', text: '旧'.repeat(30_000) } }])
  database.transaction(db => {
    db.run(`INSERT INTO canvas_splits (id,project_id,source_key,digest,session_id,call_id,entries)
      VALUES ('old', 'project', 'source', 'hash', 'session', 'call', ?)`, [original])
  })
  unregister()
  database.registerMigrations('canvas', CANVAS_MIGRATIONS)
  database.read(db => {
    const row = db.get("SELECT * FROM canvas_splits WHERE id='old'")!
    expect(row.created_at).toBeGreaterThan(0)
    expect(row.updated_at).toBe(row.created_at)
    expect(Buffer.byteLength(String(row.entries))).toBeLessThan(65536)
    expect(loadEntries(db, String(row.entries))).toEqual(JSON.parse(original))
  })
})

it('同一作品交给两个工作区，更新和撤销只影响目标批次的版本', () => {
  const { database, provider, open } = setup()
  const draft = { scriptId: ScriptIdSchema.parse(uuidv7()), documentId: DocumentIdSchema.parse(uuidv7()), version: 1 }
  const first = provider.splitText({ ...input, draft }, origin)
  const other = provider.splitText({ ...input, projectId: newProjectId(), draft }, { ...origin, callId: 'other' })
  const next = { ...draft, version: 2 }
  const updated = open().splitText({ ...input, draft: next, decision: { batchId: first.batchId, action: 'update' } },
    { ...origin, callId: 'update' })
  const links = database.read(splitDrafts)
  for (const { canvasId } of first.canvases) expect(links.get(canvasId)).toEqual(next)
  for (const { canvasId } of other.canvases) expect(links.get(canvasId)).toEqual(draft)
  const restarted = open()
  restarted.undoSplit(updated.batchId, origin)
  expect(database.read(splitDrafts).get(first.canvases[0]!.canvasId)).toEqual(draft)
  restarted.undoSplit(first.batchId, origin)
  expect([...database.read(splitDrafts).keys()].sort()).toEqual(other.canvases.map(item => item.canvasId).sort())
})
