// @vitest-environment jsdom
/** 页面操作：空状态、新建、导入、整理、删除撤销、搜索、冲突和离开前保存。 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { newProjectId } from '@hua/ids'
import type { CollectionId, KnowledgeLibrary, KnowledgeText, KnowledgeVersion } from '@hua/knowledge/types'
import { afterEach, expect, it, vi } from 'vitest'
import { KnowledgePage, type KnowledgePageProps } from '../src/client/KnowledgePage.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { KnowledgeActions, KnowledgeTranslate } from '../src/client/types.ts'

afterEach(cleanup)

const t: KnowledgeTranslate = (key, params) => zh[key].replace(/\{(\w+)\}/gu, (_match, name: string) => String(params?.[name]))

function fail(code: string) {
  return Object.assign(new Error(code), { code })
}

const book: KnowledgeLibrary = {
  id: 'test' as CollectionId, name: '山谷', source: 'local', description: '', cover: 'valley', deletedAt: null,
}

async function enter() {
  fireEvent.click(await screen.findByRole('button', { name: /^山谷/u }))
}

function mount(initial: Record<string, string> = {}, override: Partial<KnowledgeActions> = {}, translate = t, startChat: KnowledgePageProps['startChat'] = async () => undefined) {
  let counter = 0
  const files = new Map<string, KnowledgeText>()
  const folders = new Set<string>()
  const put = (path: string, text: string) => {
    files.set(path, { text, version: String(++counter) as KnowledgeVersion })
    for (let at = path.lastIndexOf('/'); path.slice(0, at) !== '知识库' && at > 0; at = path.lastIndexOf('/', at - 1)) folders.add(path.slice(0, at))
  }
  for (const [path, text] of Object.entries(initial)) put(path, text)
  const projectId = newProjectId()
  const other = newProjectId()
  let notify = () => {}
  let leave: ((resume: () => void) => void) | undefined
  const actions: KnowledgeActions = {
    libraries: async () => [book],
    createLibrary: async input => ({ ...book, ...input }),
    references: async () => [],
    reference: async () => {},
    pinned: async () => [],
    setAlways: async () => {},
    workspaces: async () => ({
      currentProjectId: projectId,
      workspaces: [{ projectId, title: 'default-workspace', registered: true }, { projectId: other, title: '短片', registered: true }],
    }),
    list: async () => ({
      entries: [
        ...[...folders].map(path => ({ path, kind: 'folder' as const })), ...[...files.keys()].map(path => ({ path, kind: 'file' as const })),
      ],
      truncated: false,
    }),
    opening: async (_library, path) => files.get(path)?.text ?? '',
    read: async (_scope, path) => {
      const file = files.get(path)
      if (!file) throw fail('knowledge/missing')
      return file
    },
    write: async (_scope, path, text, version) => {
      const file = files.get(path)
      if ((file?.version ?? null) !== version) return { status: 'conflict', current: file ?? null }
      put(path, text)
      return { status: 'saved', version: String(counter) as KnowledgeVersion }
    },
    create: async (_scope, draft) => {
      const path = `${draft.folder}/${draft.name}${draft.kind === 'folder' || /\.(md|txt)$/u.test(draft.name) ? '' : '.md'}`
      if (files.has(path) && !draft.keepBoth) throw fail('knowledge/exists')
      if (draft.kind === 'folder') folders.add(path)
      else put(path, draft.text ?? '')
      return path
    },
    move: async (_scope, path, target) => {
      const file = files.get(path)
      if (!file) throw fail('knowledge/missing')
      files.delete(path)
      files.set(target, file)
    },
    remove: async (_scope, path) => {
      const file = files.get(path)
      files.delete(path)
      if (file) files.set('trash:' + path, file)
      const deleted = { path: 'trash:' + path, original: path, deletedAt: 1 }
      return deleted
    },
    listDeleted: async () => [],
    restore: async (_scope, path) => {
      const file = files.get(path)
      files.delete(path)
      if (file) files.set(path.slice(6), file)
      return path.slice(6)
    },
    search: async (_scope, query) => ({
      items: [...files].filter(([, file]) => file.text.includes(query)).map(([path, file]) => ({
        path, snippet: file.text, passage: { libraryId: 'test' as CollectionId, path, ...file, start: 0, end: file.text.length, relevance: 1 },
      })), truncated: false,
    }),
    watch: (_scope, changed) => {
      notify = changed
      return () => {}
    },
    deferLeave: prompt => {
      leave = prompt
      return () => {}
    },
    ...override,
  }
  render(<KnowledgePage startChat={startChat} actions={actions} t={translate} />)
  return { files, put, changed: () => { notify() }, leave: (resume: () => void) => { leave?.(resume) } }
}

const editor = () => screen.findByRole('textbox', { name: /的正文$/u })

function menu(name: string, action: string) {
  fireEvent.click(screen.getAllByRole('button', { name: `${name} 的更多操作` })[0]!)
  fireEvent.click(screen.getByRole('menuitem', { name: action }))
}

it('ignores a late directory and leaves the active library open on workspace change', async () => {
  const first = newProjectId()
  const other = newProjectId()
  const workspaces = [
    { projectId: first, title: 'default-workspace', registered: true },
    { projectId: other, title: '北岸', registered: true },
  ]
  const initial = Promise.withResolvers<Awaited<ReturnType<KnowledgeActions['workspaces']>>>()
  let refresh = () => {}
  mount({ '知识库/灯塔.md': '初稿' }, {
    workspaces: vi.fn<KnowledgeActions['workspaces']>()
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValue({ workspaces, currentProjectId: other }),
    references: async id => id === other ? [{ libraryId: book.id, enabled: true }] : [],
    onWorkspaceChange: listener => { refresh = listener; return vi.fn() },
  })
  await act(async () => { refresh() })
  await enter()
  await screen.findByText('灯塔')
  await act(async () => { initial.resolve({ workspaces: [], currentProjectId: first }) })
  expect(screen.getByRole('button', { name: /北岸/u })).toBeTruthy()
  fireEvent.click(screen.getByText('灯塔'))
  fireEvent.change(await editor(), { target: { value: '改' } })
  await act(async () => { refresh() })
  expect((await editor() as HTMLTextAreaElement).value).toBe('改')
})

for (const [locale, copy] of Object.entries({ en, zh })) {
  it(`allows creating a library without any workspace in ${locale}`, async () => {
    const createLibrary = vi.fn<KnowledgeActions['createLibrary']>().mockRejectedValueOnce(fail('knowledge/exists'))
      .mockResolvedValueOnce(book)
    mount({}, { createLibrary, libraries: async () => [], workspaces: async () => ({ workspaces: [] }) }, key => copy[key])
    fireEvent.click(await screen.findByText(copy.newLibrary))
    const form = screen.getByRole('dialog')
    const submit = within(form).getByRole('button', { name: copy.create })
    fireEvent.click(submit)
    await screen.findByText(copy.nameRequired)
    fireEvent.change(within(form).getByLabelText(copy.name), { target: { value: '山谷' } })
    fireEvent.click(within(form).getAllByRole('radio')[1]!)
    fireEvent.click(submit)
    await screen.findByText(copy.duplicateLibrary)
    expect(createLibrary).toHaveBeenCalledWith({ name: '山谷', cover: 'portrait' })
    fireEvent.click(submit)
    await screen.findByText(copy.emptyTitle)
  })
}

it('starts empty, pastes text into a new source and opens it', async () => {
  const { files } = mount()
  await enter()
  await screen.findByText('还没有资料')
  expect(screen.getByText(zh.emptyHint)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '添加资料' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '粘贴文字' }))
  const dialog = await screen.findByRole('dialog', { name: '粘贴文字' })
  fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
  expect(await within(dialog).findByText('请填写名称。')).toBeTruthy()
  fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: '灯塔' } })
  fireEvent.change(within(dialog).getByLabelText('正文'), { target: { value: '夜里亮着' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
  expect((await editor() as HTMLTextAreaElement).value).toBe('夜里亮着')
  expect(files.get('知识库/灯塔.md')?.text).toBe('夜里亮着')
})

it('imports supported files with their encoding and names the rest', async () => {
  const { files } = mount({ '知识库/旧.md': '' })
  await enter()
  await screen.findByText('旧')
  const text = new File([Uint8Array.of(0xb5, 0xc6)], '小说.txt')
  fireEvent.change(screen.getByTestId('knowledge-import'), { target: { files: [text, new File(['x'], '图.png')] } })
  expect(await screen.findByText('已导入 1 份资料。无法导入 图.png。')).toBeTruthy()
  expect(files.get('知识库/小说.txt')?.text).toBe('灯')
})

it('renames an open source after saving it and undoes a deletion', async () => {
  const { files } = mount({ '知识库/港口/灯塔.md': '旧' })
  await enter()
  fireEvent.click(await screen.findByRole('button', { name: '灯塔' }))
  fireEvent.change(await editor(), { target: { value: '新' } })
  menu('灯塔', '重命名')
  const dialog = await screen.findByRole('dialog', { name: '重命名' })
  fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: '雾笛' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
  await screen.findByRole('textbox', { name: '雾笛 的正文' })
  expect([...files].map(([path, file]) => [path, file.text])).toEqual([['知识库/港口/雾笛.md', '新']])
  menu('雾笛', '删除')
  await screen.findByText('已删除「雾笛」。')
  expect(files.has('知识库/港口/雾笛.md')).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '撤销' }))
  await screen.findByText('已恢复「雾笛」。')
  expect(files.get('知识库/港口/雾笛.md')?.text).toBe('新')
})

it('shows external edits and asks before replacing either side', async () => {
  const { files, put, changed, leave } = mount({ '知识库/灯塔.md': '旧' })
  await enter()
  fireEvent.click(await screen.findByRole('button', { name: '灯塔' }))
  const input = await editor() as HTMLTextAreaElement
  put('知识库/灯塔.md', '外部一')
  changed()
  await waitFor(() => { expect(input.value).toBe('外部一') })
  fireEvent.change(input, { target: { value: '我的' } })
  put('知识库/灯塔.md', '外部二')
  changed()
  await screen.findByText(zh.conflictBanner)
  const resume = vi.fn()
  leave(resume)
  const dialog = await screen.findByRole('dialog', { name: '两边都有修改' })
  expect(within(dialog).getByText('我的')).toBeTruthy()
  expect(within(dialog).getByText('外部二')).toBeTruthy()
  expect(resume).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('button', { name: '两份都保留' }))
  await waitFor(() => { expect(input.value).toBe('外部二') })
  expect(files.get('知识库/灯塔（我的修改）.md')?.text).toBe('我的')
  leave(resume)
  await waitFor(() => { expect(resume).toHaveBeenCalledOnce() })
})

it('keeps unsaved edits when saving fails until the user discards them', async () => {
  const { leave } = mount({ '知识库/灯塔.md': '旧' }, { write: async () => { throw fail('knowledge/io') } })
  await enter()
  fireEvent.click(await screen.findByRole('button', { name: '灯塔' }))
  fireEvent.change(await editor(), { target: { value: '我的' } })
  const resume = vi.fn()
  leave(resume)
  const dialog = await screen.findByRole('dialog', { name: '修改尚未保存' })
  fireEvent.click(within(dialog).getByRole('button', { name: '继续编辑' }))
  expect((await editor() as HTMLTextAreaElement).value).toBe('我的')
  leave(resume)
  fireEvent.click(await screen.findByRole('button', { name: '放弃修改' }))
  expect(resume).toHaveBeenCalledOnce()
})

it('searches every library by passage and saves edits before returning to the results', async () => {
  const second = { ...book, id: 'east' as CollectionId, name: '东岸' }
  const search = vi.fn<KnowledgeActions['search']>().mockResolvedValueOnce({ items: [], truncated: false })
    .mockResolvedValue({ items: [{ path: '知识库/灯塔.md', passage: {
      libraryId: second.id, path: '知识库/灯塔.md', version: 'v' as KnowledgeVersion, start: 4, end: 8, text: '夜里亮着', relevance: 1,
    } }], truncated: false })
  const { files } = mount({ '知识库/灯塔.md': '夜里亮着' }, { libraries: async () => [book, second], search })
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: '亮着' } })
  fireEvent.click(await screen.findByText('东岸 · 灯塔'))
  expect(search).toHaveBeenCalledTimes(2)
  fireEvent.change(await editor(), { target: { value: '改' } })
  fireEvent.click(screen.getByRole('button', { name: zh.back }))
  await screen.findByDisplayValue('亮着')
  expect(files.get('知识库/灯塔.md')?.text).toBe('改')
})

it('shows the first sentence under each file name and omits empty bodies and headings', async () => {
  mount({
    '知识库/港口/灯塔.md': '\uFEFF# 灯塔\r\n\r\n港口有雾。每晚鸣笛。',
    '知识库/灯塔.txt': '  A light flashes. It is red.',
    '知识库/空白.md': '  \n\t',
    '知识库/标题.md': '# 标题\n',
  })
  await enter()
  const rows = await screen.findAllByRole('button', { name: '灯塔' })
  expect(rows).toHaveLength(2)
  expect(await within(rows[0]!).findByText('港口有雾。')).toBeTruthy()
  expect(await within(rows[1]!).findByText('A light flashes.')).toBeTruthy()
  for (const name of ['空白', '标题', '港口']) {
    expect(screen.getByRole('button', { name }).querySelector('small')).toBeNull()
  }
})

it('ignores stale summaries and keeps files accessible when a preview fails', async () => {
  const late = Promise.withResolvers<string>()
  const opening = vi.fn<KnowledgeActions['opening']>().mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce('新内容！下一句。').mockRejectedValue(fail('knowledge/missing'))
  const { changed } = mount({ '知识库/灯塔.md': '仍可打开' }, { opening })
  await enter()
  await waitFor(() => { expect(opening).toHaveBeenCalledTimes(1) })
  act(changed)
  const row = await screen.findByRole('button', { name: '灯塔' })
  await within(row).findByText('新内容！')
  expect(opening.mock.calls[0]![2].aborted).toBe(true)
  await act(async () => { late.resolve('旧内容') })
  expect(row.textContent).toBe('灯塔新内容！')
  act(changed)
  await waitFor(() => { expect(row.querySelector('small')).toBeNull() })
  fireEvent.click(row)
  expect((await editor() as HTMLTextAreaElement).value).toBe('仍可打开')
})

it('keeps a failed switch unchanged and accepts clipboard text outside the editor', async () => {
  const setAlways = vi.fn<KnowledgeActions['setAlways']>().mockRejectedValueOnce(fail('knowledge/missing'))
  mount({ '知识库/灯塔.md': '旧' }, { setAlways })
  await enter()
  const toggle = await screen.findByRole('switch')
  fireEvent.click(toggle)
  await screen.findByText(zh.errorMissing)
  expect(setAlways).toHaveBeenCalledWith(book.id, '知识库/灯塔.md', true)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(screen.getByText('灯塔'))
  fireEvent.paste(await editor(), { clipboardData: { getData: () => '直接编辑' } })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.paste(document.body, { clipboardData: { getData: () => '粘贴的文字' } })
  await screen.findByDisplayValue('粘贴的文字')
})

it('imports all batches of a dropped directory under the folder name allocated by the Host', async () => {
  const create = vi.fn<KnowledgeActions['create']>().mockResolvedValueOnce('知识库/岛 (2)')
    .mockResolvedValueOnce('知识库/岛 (2)/海.md').mockResolvedValueOnce('知识库/岛 (2)/灯塔.txt')
  mount({}, { create })
  await enter()
  const empty = await screen.findByTestId('knowledge-empty')
  const source = (name: string) => ({ isFile: true, isDirectory: false, name, file: (send: (file: File) => void) => { send(new File(['记录'], name)) } })
  const batches = [[source('海.markdown')], [source('灯塔.txt')], []]
  const folder = {
    name: '岛', isDirectory: true,
    createReader: () => ({ readEntries: (send: (entries: ReturnType<typeof source>[]) => void) => { send(batches.shift() ?? []) } }),
  }
  fireEvent.drop(empty, { dataTransfer: { types: ['Files'], items: [{ kind: 'file', webkitGetAsEntry: () => folder }] } })
  await screen.findByText('已导入 2 份资料。')
  expect(create.mock.calls.map(([scope, draft]) => [scope, draft])).toEqual([
    [{ libraryId: book.id }, { folder: '知识库', kind: 'folder', name: '岛', keepBoth: true }],
    [{ libraryId: book.id }, { folder: '知识库/岛 (2)', kind: 'file', name: '海.md', text: '记录', keepBoth: true }],
    [{ libraryId: book.id }, { folder: '知识库/岛 (2)', kind: 'file', name: '灯塔.txt', text: '记录', keepBoth: true }],
  ])
})

it('开始对话失败后留在库内，显示原因并允许重试', async () => {
  const start = vi.fn<KnowledgePageProps['startChat']>()
    .mockResolvedValueOnce('errorWorkspace').mockResolvedValueOnce('loadFailed').mockRejectedValueOnce(new Error())
  mount({}, {}, t, start)
  await enter()
  const button = await screen.findByRole('button', { name: zh.startChat })
  for (const message of [zh.errorWorkspace, zh.loadFailed, zh.chatFailed]) {
    fireEvent.click(button)
    expect(await screen.findByText(message)).toBeTruthy()
    expect(start).toHaveBeenLastCalledWith(book.id)
  }
})
