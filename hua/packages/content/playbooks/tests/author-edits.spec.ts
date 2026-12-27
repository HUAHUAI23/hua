import { brandString } from '@deepseek-ai/dsh-brand'
import { newDocumentId, type BasisRef } from '@hua/documents'
import type { Checkpoint, CheckpointId, StageId, StepId } from '@hua/playbooks'
import { expect, it } from 'vitest'
import { authorPassages, currentRevision } from '../src/author-edits.ts'

const documentId = newDocumentId()
const id = (name: string) => brandString<CheckpointId>(name)
const position = { stageId: brandString<StageId>('s'), stepId: brandString<StepId>('t'), episode: null }

function history(...entries: ({ kind: 'adopt' | 'amend' } | { kind: 'reopen'; mode: 'continue' | 'redo'; from: number })[]): Checkpoint[] {
  return entries.map((entry, index) => ({
    id: id(String(index + 1)), seq: index + 1, position, parentId: index ? id(String(index)) : null, inputs: [], documentId, version: index + 1,
    ...(entry.kind === 'reopen' ? { kind: 'reopen', mode: entry.mode, sourceId: id(String(entry.from)) } : { kind: entry.kind }),
  }))
}
const reader = (...texts: string[]) => ({ version }: BasisRef) => texts[version - 1]!

it('连续的作者改动合为一段，段内空行保留，模型写的行分隔段落', () => {
  expect(authorPassages('甲\n\n乙\n模型\n丙\n\n模型', new Set(['甲', '乙', '丙']))).toEqual(['甲\n\n乙', '丙'])
  expect(authorPassages('模型', new Set())).toEqual([])
})

it('模型再次改稿后，仍列出更早手改中保留下来的段落', () => {
  const read = reader('开头\n结尾', '开头\n她没有回头\n雨停了\n结尾', '新开头\n她没有回头\n结尾')
  const requests = new Map([[id('1'), { request: '写雨夜' }], [id('3'), { request: '换开头' }]])
  expect(currentRevision(history({ kind: 'adopt' }, { kind: 'amend' }, { kind: 'adopt' }), read, requests)).toEqual({
    text: '新开头\n她没有回头\n结尾', authorEdits: ['她没有回头'], previousRequests: ['写雨夜', '换开头'],
  })
})

it('从历史稿继续时不带入已放弃稿件的改动与要求，选择重做时从头写', () => {
  const read = reader('初稿', '二稿', '初稿')
  const requests = new Map([
    [id('1'), { request: '第一轮' }],
    [id('2'), { request: '第二轮', notes: { previousRequests: ['第一轮', '备选意见'], authorEdits: ['初稿'] } }],
  ])
  const steps = [{ kind: 'adopt' }, { kind: 'adopt' }] as const
  expect(currentRevision(history(...steps, { kind: 'reopen', mode: 'continue', from: 1 }), read, requests))
    .toEqual({ text: '初稿', authorEdits: [], previousRequests: ['第一轮'] })
  const redo = history(...steps, { kind: 'reopen', mode: 'redo', from: 1 }, { kind: 'amend' })
  expect(currentRevision(redo.slice(0, 3), read, requests)).toBeUndefined()
  expect(currentRevision(redo, reader('初稿', '二稿', '初稿', '初稿\n手写'), requests))
    .toEqual({ text: '初稿\n手写', authorEdits: ['手写'], previousRequests: [] })
  expect(currentRevision([], read, requests)).toBeUndefined()
})

it('无意见重写后采纳的空记录截断之前的要求和手改', () => {
  const requests = new Map([
    [id('1'), { request: '写雨夜' }],
    [id('3'), { request: null, notes: { previousRequests: [], authorEdits: [] } }],
  ])
  const checkpoints = history({ kind: 'adopt' }, { kind: 'amend' }, { kind: 'adopt' })
  expect(currentRevision(checkpoints, reader('渡口', '渡口\n雨停了', '雨停了'), requests))
    .toEqual({ text: '雨停了', previousRequests: [], authorEdits: [] })
})
