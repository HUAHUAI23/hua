/** 对话覆盖、资料版本与错误结果。 */
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { uuidv7 } from '@hua/ids'
import type { CollectionId } from '@hua/knowledge/types'
import { enabled } from '../src/client/Picker.tsx'
import { readPassages } from '../src/client/passages.ts'

describe('知识库引用和依据', () => {
  it('对话排除优先于默认值，未指定时继承，另加的库不影响默认值', () => {
    const a = brandString<CollectionId>(uuidv7())
    const b = brandString<CollectionId>(uuidv7())
    const state = { books: [], defaults: new Set([a]), overrides: new Map([[a, false], [b, true]]) }
    expect(enabled(state, a)).toBe(false)
    expect(enabled(state, b)).toBe(true)
    state.overrides.clear()
    expect(enabled(state, a)).toBe(true)
    expect(enabled(state, b)).toBe(false)
  })

  it('只接受工具返回的段落及对应的原文区间', () => {
    const valid = { libraryId: uuidv7(), version: 'v1', path: '知识库/灯塔.md', start: 3, end: 6, text: '灯🪔', relevance: 1 }
    const meta = { schema: 'hua.knowledge.passages.v1', version: 1, passages: [valid] }
    expect(readPassages(meta)).toEqual([valid])
    expect(readPassages(JSON.stringify(meta))).toEqual([])
    expect(readPassages({ ...meta, version: 2 })).toEqual([])
    expect(readPassages({ ...meta, passages: [null, {}, { ...valid, end: 5 }, { ...valid, libraryId: '' }] })).toEqual([])
  })
})
