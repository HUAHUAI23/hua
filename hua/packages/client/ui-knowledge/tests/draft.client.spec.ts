/** 编辑中的资料：换行保留、自动保存、外部改动和冲突选择。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KnowledgeText, KnowledgeVersion } from '@hua/knowledge/types'
import { Draft, SAVE_DELAY_MS } from '../src/client/draft.ts'
import { buildTree, decodeText, movedPath, toEditor, toFile } from '../src/client/text.ts'

describe('text', () => {
  it('keeps the byte order mark and untouched line endings', () => {
    const raw = '\uFEFF一\r\n二\n三\r\n'
    expect(toEditor(raw)).toBe('一\n二\n三\n')
    expect(toFile(raw, '一\n二\n三\n')).toBe(raw)
    expect(toFile(raw, '一\n二改\n新增\n三\n')).toBe('\uFEFF一\r\n二改\r\n新增\r\n三\r\n')
    expect(toFile(raw, '二\n三\n')).toBe('\uFEFF二\n三\r\n')
    expect(toFile('一\n二', '一\n三\n')).toBe('一\n三\n')
    expect(toFile('', '一\n')).toBe('一\n')
  })

  it('decodes Unicode and Simplified Chinese files and refuses binary data', () => {
    expect(decodeText(new TextEncoder().encode('\uFEFF灯塔'))).toBe('灯塔')
    expect(decodeText(Uint8Array.of(0xff, 0xfe, 0x6f, 0x70))).toBe('灯')
    expect(decodeText(Uint8Array.of(0xb5, 0xc6, 0xcb, 0xfe))).toBe('灯塔')
    expect(decodeText(Uint8Array.of(0x89, 0x50, 0, 0))).toBeUndefined()
  })

  it('nests folders before files and follows a moved folder', () => {
    const tree = buildTree([
      { path: '知识库/b.md', kind: 'file' }, { path: '知识库/港口', kind: 'folder' }, { path: '知识库/港口/a.md', kind: 'file' },
    ])
    expect(tree.map(node => node.path)).toEqual(['知识库/港口', '知识库/b.md'])
    expect(tree[0]?.children.map(node => node.path)).toEqual(['知识库/港口/a.md'])
    expect(movedPath('知识库/港口/a.md', '知识库/港口', '知识库/码头')).toBe('知识库/码头/a.md')
    expect(movedPath('知识库/港口2/a.md', '知识库/港口', '知识库/码头')).toBe('知识库/港口2/a.md')
  })
})

describe('draft', () => {
  const path = '知识库/灯塔.md'
  const missing = new Error('missing')
  let disk: Map<string, KnowledgeText>
  let writes: string[]
  let counter = 0
  const put = (target: string, text: string) => { disk.set(target, { text, version: String(++counter) as KnowledgeVersion }) }
  const textOf = (target: string) => disk.get(target)?.text

  beforeEach(() => {
    vi.useFakeTimers()
    disk = new Map()
    writes = []
    put(path, '一\r\n二')
  })
  afterEach(() => { vi.useRealTimers() })

  const create = () => new Draft({
    read: async target => {
      const file = disk.get(target)
      if (!file) throw missing
      return file
    },
    write: async (target, text, version) => {
      const file = disk.get(target)
      if ((file?.version ?? null) !== version) return { status: 'conflict', current: file ?? null }
      put(target, text)
      writes.push(text)
      return { status: 'saved', version: String(counter) as KnowledgeVersion }
    },
    createCopy: async (target, text) => {
      put(target, text)
      return target
    },
    isMissing: error => error === missing,
  })

  it('saves once typing stops and flushes before leaving', async () => {
    const draft = create()
    await draft.open(path)
    draft.edit('一\n二三')
    draft.edit('一\n二三四')
    expect(draft.getSnapshot().save).toBe('dirty')
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(writes).toEqual(['一\r\n二三四'])
    expect(draft.getSnapshot().save).toBe('saved')
    draft.edit('一\n五')
    const flushing = draft.flush()
    draft.edit('一\n六')
    expect(await flushing).toBe(true)
    expect(writes.slice(1)).toEqual(['一\r\n五', '一\r\n六'])
  })

  it('adopts external edits when clean and ignores timestamp-only changes', async () => {
    const draft = create()
    await draft.open(path)
    put(path, '外部')
    await draft.refresh()
    expect(draft.getSnapshot()).toMatchObject({ value: '外部', save: 'saved' })
    draft.edit('外部加一句')
    put(path, '外部')
    expect(await draft.flush()).toBe(true)
    expect(textOf(path)).toBe('外部加一句')
    disk.delete(path)
    await draft.refresh()
    expect(draft.getSnapshot().phase).toBe('missing')
  })

  it.each([
    ['mine', '我的', undefined], ['theirs', '外部', undefined], ['both', '外部', '我的'],
  ] as const)('waits for a choice when both sides changed: %s', async (choice, kept, copied) => {
    const draft = create()
    await draft.open(path)
    draft.edit('我的')
    put(path, '外部')
    expect(await draft.flush()).toBe(false)
    expect(textOf(path)).toBe('外部')
    draft.edit('我的')
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(textOf(path)).toBe('外部')
    await draft.resolve(choice, '知识库/副本.md')
    expect(textOf(path)).toBe(kept)
    expect(textOf('知识库/副本.md')).toBe(copied)
    expect(draft.getSnapshot()).toMatchObject({ value: kept, save: 'saved' })
    expect(draft.getSnapshot().conflict).toBeUndefined()
  })

  it('keeps edits when the file disappears and can write it again', async () => {
    const draft = create()
    await draft.open(path)
    draft.edit('我的')
    disk.delete(path)
    await draft.refresh()
    expect(draft.getSnapshot()).toMatchObject({ value: '我的', conflict: { current: null } })
    await draft.resolve('mine')
    expect(textOf(path)).toBe('我的')
  })

  it('clears a conflict once the file returns to the version being edited', async () => {
    const draft = create()
    await draft.open(path)
    draft.edit('我的')
    put(path, '外部')
    await draft.refresh()
    expect(draft.getSnapshot().conflict).toBeDefined()
    put(path, '一\r\n二')
    await draft.refresh()
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(textOf(path)).toBe('我的')
  })
})
