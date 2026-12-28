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
    expect(toFile('一\r\n二\r\n', '一\n新\n二\n')).toBe('一\r\n新\r\n二\r\n')
  })

  it('keeps the ending of a line between two edited ones', () => {
    const raw = '一\r\n二\n三\r\n'
    expect(toFile(raw, '一改\n二\n三改\n')).toBe('一改\r\n二\n三改\r\n')
    expect(toFile(raw, '一\n插入\n二\n三\n末尾\n')).toBe('一\r\n插入\r\n二\n三\r\n末尾\r\n')
    expect(toFile('a\nb\r\nc\nd\r\ne\r\n', 'a1\nb\nc\ne\n')).toBe('a1\r\nb\r\nc\ne\r\n')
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
  /** Host 发布新正文之后、最终核对之前运行。 */
  let published: (() => void) | undefined
  // 与 Host 相同，版本只取决于正文。
  const versionOf = (text: string) => ('v:' + text) as KnowledgeVersion
  const put = (target: string, text: string) => { disk.set(target, { text, version: versionOf(text) }) }
  /** 非空时读写结果先扣留，由用例决定返回的先后。 */
  let held: { readonly kind: 'read' | 'write'; readonly release: () => void }[] | undefined
  const hold = async (kind: 'read' | 'write') => {
    if (held) await new Promise<void>(release => { held?.push({ kind, release }) })
  }
  const settle = () => vi.advanceTimersByTimeAsync(0)
  const textOf = (target: string) => disk.get(target)?.text

  beforeEach(() => {
    vi.useFakeTimers()
    disk = new Map()
    writes = []
    published = undefined
    held = undefined
    put(path, '一\r\n二')
  })
  afterEach(() => { vi.useRealTimers() })

  const create = () => new Draft({
    read: async target => {
      const file = disk.get(target)
      await hold('read')
      if (!file) throw missing
      return file
    },
    write: async (target, text, version) => {
      const file = disk.get(target)
      const matched = (file?.version ?? null) === version
      if (matched) {
        put(target, text)
        writes.push(text)
        published?.()
      }
      const current = disk.get(target) ?? null
      await hold('write')
      return current?.text === text ? { status: 'saved', version: current.version } : { status: 'conflict', current }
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

  /** 放行第 n 个扣留的读写。 */
  const release = async (n: number) => {
    const item = held?.[n]
    if (!item) throw new Error(`nothing held at ${String(n)}`)
    item.release()
    await settle()
  }

  it('reads again when the file changes during the first read', async () => {
    const draft = create()
    held = []
    const opening = draft.open(path)
    put(path, '外部')
    await draft.refresh()
    await draft.refresh()
    expect(held).toHaveLength(1)
    await release(0)
    expect(held).toHaveLength(2)
    await release(1)
    await opening
    expect(draft.getSnapshot()).toMatchObject({ phase: 'ready', value: '外部', save: 'saved' })
  })

  it('recovers from a failed first read once a change was reported', async () => {
    const draft = create()
    disk.delete(path)
    held = []
    const opening = draft.open(path)
    put(path, '外部')
    await draft.refresh()
    await release(0)
    await release(1)
    await opening
    expect(draft.getSnapshot()).toMatchObject({ phase: 'ready', value: '外部' })
  })

  it.each([[0, 1, 2], [2, 1, 0], [1, 2, 0], [2, 0, 1]])('shows the latest content when reads return in the order %i %i %i', async (...order) => {
    const draft = create()
    await draft.open(path)
    held = []
    for (const text of ['第一次', '第二次', '第三次']) {
      put(path, text)
      void draft.refresh()
    }
    for (const n of order) await release(n)
    expect(draft.getSnapshot()).toMatchObject({ value: '第三次', save: 'saved' })
  })

  it('keeps the latest external content in a conflict when an older read returns last', async () => {
    const draft = create()
    await draft.open(path)
    draft.edit('我的')
    held = []
    put(path, '外部一')
    void draft.refresh()
    put(path, '外部二')
    void draft.refresh()
    await release(1)
    await release(0)
    expect(draft.getSnapshot()).toMatchObject({ value: '我的', save: 'dirty', conflict: { current: { text: '外部二' } } })
    held = undefined
    await draft.resolve('mine')
    expect(textOf(path)).toBe('我的')
  })

  it('discards a read that started before a save and checks the file again', async () => {
    const draft = create()
    await draft.open(path)
    held = []
    void draft.refresh()
    draft.edit('我的')
    const saving = draft.flush()
    await settle()
    expect(held.map(item => item.kind)).toEqual(['read', 'write'])
    await release(1)
    expect(await saving).toBe(true)
    await release(0)
    expect(draft.getSnapshot()).toMatchObject({ value: '我的', save: 'saved' })
    put(path, '外部')
    // 重新读取的结果早于这次外部写入，由它自己的通知带来新内容。
    void draft.refresh()
    await release(3)
    await release(2)
    expect(draft.getSnapshot()).toMatchObject({ value: '外部', save: 'saved' })
    expect(textOf(path)).toBe('外部')
  })

  it('shows an external write reported while saving, and asks when there are newer edits', async () => {
    for (const edited of [false, true]) {
      put(path, '一\r\n二')
      const draft = create()
      await draft.open(path)
      draft.edit('我的')
      held = []
      const saving = draft.flush()
      await settle()
      put(path, '外部')
      void draft.refresh()
      if (edited) draft.edit('我的，又改')
      held[0]?.release()
      held = undefined
      expect(await saving).toBe(!edited)
      await settle()
      expect(textOf(path)).toBe('外部')
      expect(draft.getSnapshot()).toMatchObject(edited
        ? { value: '我的，又改', save: 'dirty', conflict: { current: { text: '外部' } } }
        : { value: '外部', save: 'saved' })
    }
  })

  it.each(['外部', undefined])('keeps edits through refreshes when the saved file becomes %s before the save returns', async external => {
    const draft = create()
    await draft.open(path)
    draft.edit('我的')
    published = () => {
      if (external === undefined) disk.delete(path)
      else put(path, external)
    }
    const saving = draft.flush()
    void draft.refresh()
    expect(await saving).toBe(false)
    published = undefined
    await draft.refresh()
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(textOf(path)).toBe(external)
    expect(draft.getSnapshot()).toMatchObject({ value: '我的', save: 'dirty', conflict: { current: external === undefined ? null : { text: external } } })
    await draft.resolve('both', '知识库/副本.md')
    expect([textOf(path), textOf('知识库/副本.md')]).toEqual([external, '我的'])
  })

  it('uses the content on disk that arrived while the copy was being saved', async () => {
    const draft = create()
    await draft.open(path)
    draft.edit('我的')
    put(path, '外部一')
    expect(await draft.flush()).toBe(false)
    const resolving = draft.resolve('both', '知识库/副本.md')
    put(path, '外部二')
    await draft.refresh()
    await resolving
    await draft.refresh()
    expect(draft.getSnapshot()).toMatchObject({ value: '外部二', save: 'saved' })
    expect(textOf('知识库/副本.md')).toBe('我的')
  })
})
