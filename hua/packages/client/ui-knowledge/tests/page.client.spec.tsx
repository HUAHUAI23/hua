// @vitest-environment jsdom
/** 页面操作：空状态、新建、导入、整理、删除撤销、搜索、冲突和离开前保存。 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { newProjectId } from '@hua/ids'
import type { CollectionId, KnowledgeText, KnowledgeVersion } from '@hua/knowledge/types'
import { afterEach, expect, it, vi } from 'vitest'
import { KnowledgePage } from '../src/client/KnowledgePage.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { KnowledgeActions, KnowledgeTranslate } from '../src/client/types.ts'

afterEach(cleanup)

const t: KnowledgeTranslate = (key, params) => zh[key].replace(/\{(\w+)\}/gu, (_match, name: string) => String(params?.[name]))

function fail(code: string) {
  return Object.assign(new Error(code), { code })
}

function mount(initial: Record<string, string> = {}, override: Partial<KnowledgeActions> = {}, translate = t) {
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
    workspaces: async () => ({
      currentProjectId: projectId,
      workspaces: [{ projectId, title: 'default-workspace', registered: true }, { projectId: other, title: '短片', registered: true }],
    }),
    list: async scope => ({
      entries: 'projectId' in scope && scope.projectId === other ? [] : [
        ...[...folders].map(path => ({ path, kind: 'folder' as const })), ...[...files.keys()].map(path => ({ path, kind: 'file' as const })),
      ],
      truncated: false,
    }),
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
  render(<KnowledgePage actions={actions} t={translate} />)
  return { files, put, changed: () => { notify() }, leave: (resume: () => void) => { leave?.(resume) } }
}

const editor = () => screen.findByRole('textbox', { name: /的正文$/u })

function menu(name: string, action: string) {
  fireEvent.click(screen.getAllByRole('button', { name: `${name} 的更多操作` })[0]!)
  fireEvent.click(screen.getByRole('menuitem', { name: action }))
}

it('follows the main workspace, ignoring a late directory and saving edits before switching', async () => {
  const first = newProjectId()
  const other = newProjectId()
  const workspaces = [
    { projectId: first, title: 'default-workspace', registered: true },
    { projectId: other, title: '北岸', registered: true },
  ]
  const initial = Promise.withResolvers<Awaited<ReturnType<KnowledgeActions['workspaces']>>>()
  let refresh = () => {}
  const { files } = mount({ '知识库/灯塔.md': '初稿' }, {
    workspaces: vi.fn<KnowledgeActions['workspaces']>()
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce({ workspaces, currentProjectId: other })
      .mockResolvedValueOnce({ workspaces, currentProjectId: first }),
    onWorkspaceChange: listener => { refresh = listener; return vi.fn() },
  })
  await act(async () => { refresh() })
  await screen.findByText('灯塔')
  await act(async () => { initial.resolve({ workspaces, currentProjectId: first }) })
  expect(screen.getByRole('button', { name: '工作区 北岸' })).toBeTruthy()
  fireEvent.click(screen.getByText('灯塔'))
  fireEvent.change(await editor(), { target: { value: '改' } })
  await act(async () => { refresh() })
  await screen.findByRole('button', { name: '工作区 默认工作区' })
  expect(files.get('知识库/灯塔.md')?.text).toBe('改')
})

for (const [locale, copy] of Object.entries({ en, zh })) {
  it(`explains which library the page edits before selecting a workspace in ${locale}`, async () => {
    mount({}, { workspaces: async () => ({ workspaces: [] }) }, key => copy[key])
    expect(await screen.findByText(copy.noWorkspaceHint)).toBeTruthy()
  })

  it(`suggests switching an unavailable workspace in ${locale}`, async () => {
    mount({}, { list: () => Promise.reject(fail('knowledge/workspace-unavailable')) }, key => copy[key])
    expect(await screen.findByText(copy.errorWorkspace)).toBeTruthy()
  })
}

it('starts empty, pastes text into a new source and opens it', async () => {
  const { files } = mount()
  await screen.findByText('还没有资料')
  expect(screen.getByText(zh.emptyHint)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '新建' }))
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
  await screen.findByText('旧')
  const text = new File([Uint8Array.of(0xb5, 0xc6)], '小说.txt')
  fireEvent.change(screen.getByTestId('knowledge-import'), { target: { files: [text, new File(['x'], '图.png')] } })
  expect(await screen.findByText('已导入 1 份资料。无法导入 图.png。')).toBeTruthy()
  expect(files.get('知识库/小说.txt')?.text).toBe('灯')
})

it('renames an open source after saving it and undoes a deletion', async () => {
  const { files } = mount({ '知识库/港口/灯塔.md': '旧' })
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

it('searches content and saves before switching workspaces', async () => {
  const { files } = mount({ '知识库/灯塔.md': '夜里亮着', '知识库/船.md': '帆' })
  await screen.findByText('船')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '亮着' } })
  await screen.findByText('夜里亮着')
  expect(screen.queryByText('船')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /灯塔/u }))
  fireEvent.change(await editor(), { target: { value: '改' } })
  fireEvent.click(screen.getByRole('button', { name: '工作区 默认工作区' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '短片' }))
  await screen.findByText('还没有资料')
  expect(files.get('知识库/灯塔.md')?.text).toBe('改')
})
