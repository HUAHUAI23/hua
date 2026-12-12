import { describe, expect, test } from 'bun:test'
import type { StoryDocument, StoryDocumentVersion } from '@mina/contracts/modules/series/story-document'

import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import { buildDocumentRunFrame } from './document-run-frame'

const document = (content: string): StoryDocument => ({
  accountId: 'account_1',
  content,
  createdAt: '2026-01-01T00:00:00.000Z',
  docType: 'storyboard',
  format: 'storyboard',
  id: 'doc_1',
  scope: { id: 'project_1', type: 'project' },
  title: 'Storyboard',
  updatedAt: '2026-01-01T00:00:00.000Z',
  version: 4,
})

describe('DocumentRunFrame', () => {
  test('reads and writes the exact same selection', () => {
    const current = document('prefix SELECTED suffix')
    const selection = { end: 15, start: 7, version: 4 }
    const input = {
      accountId: 'account_1',
      history: [],
      run: { documentTarget: { docType: 'storyboard', selection }, id: 'run_1' },
      userId: 'user_1',
    } satisfies GenerateAssistantMessageInput
    const frame = buildDocumentRunFrame({ storyboard: current }, input, 'en')
    expect(frame.contextText).toContain('SELECTED')
    expect(frame.contextText).not.toContain('prefix')
    expect(frame.contextText).not.toContain('suffix')
    expect(frame.writeScope).toEqual({ kind: 'selection', selection })
  })

  test('uses the full target when there is no selection', () => {
    const current = document('whole document')
    const frame = buildDocumentRunFrame({ storyboard: current }, {
      accountId: 'account_1',
      history: [],
      run: { documentTarget: { docType: 'storyboard' }, id: 'run_1' },
      userId: 'user_1',
    }, 'en')
    expect(frame.contextText).toContain('whole document')
    expect(frame.contextText).not.toContain('This is a revision')
    expect(frame.writeScope).toEqual({ kind: 'full' })
  })

  test('a revision says it is the next version of the same document', () => {
    const frame = buildDocumentRunFrame({ storyboard: document('whole document') }, {
      accountId: 'account_1',
      history: [],
      run: { documentTarget: { docType: 'storyboard' }, id: 'run_1', runIntent: { mode: 'revise' } },
      userId: 'user_1',
    }, 'zh-Hans')
    expect(frame.contextText).toContain('## 当前全文（第 4 版）\nwhole document')
    expect(frame.contextText).toContain('用户没要求改变的地方保持原样')
  })

  test('a revision from an earlier version reads that version and still writes over the current one', () => {
    const current = document('version four')
    const base = { ...current, content: 'version one', version: 1, actorType: 'user', changeKind: 'manual' } as unknown as StoryDocumentVersion
    const frame = buildDocumentRunFrame({ storyboard: current }, {
      accountId: 'account_1',
      history: [],
      run: { documentTarget: { docType: 'storyboard' }, id: 'run_1', runIntent: { mode: 'revise', baseVersion: 1 } },
      userId: 'user_1',
    }, 'en', base)
    expect(frame.contextText).toContain('## Starting from v1 (the current version is v4)\nversion one')
    expect(frame.contextText).not.toContain('version four')
    expect(frame.targetDocument?.version).toBe(4)
    expect(frame.writeScope).toEqual({ kind: 'full' })
  })

  test('a whole rewrite from an earlier version reads that version, without the revision sentence', () => {
    const current = document('version three, broken')
    const base = { ...current, content: 'version two, whole', version: 2 } as unknown as StoryDocumentVersion
    const frame = buildDocumentRunFrame({ storyboard: current }, {
      accountId: 'account_1', history: [], userId: 'user_1',
      run: { documentTarget: { docType: 'storyboard' }, id: 'run_1', runIntent: { mode: 'write_episode_storyboard', baseVersion: 2 } },
    }, 'en', base)
    expect(frame.contextText).toContain('## Starting from v2 (the current version is v4)\nversion two, whole')
    expect(frame.contextText).not.toContain('This is a revision')
  })
})

