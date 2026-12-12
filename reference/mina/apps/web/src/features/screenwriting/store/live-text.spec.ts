import { beforeEach, expect, test } from 'bun:test'
import type { ScriptLiveText } from '@mina/contracts/modules/screenwriting'

import { liveTextForDocument, useScriptLiveTextStore } from './live-text'

const packet = (input: Partial<ScriptLiveText> & Pick<ScriptLiveText, 'offset' | 'text'>): ScriptLiveText => ({
  phase: 'model_text', stepRunId: 'step_run', modelCallId: 'call_a', documentId: 'doc_a', ...input,
})
const shown = (documentId: string) => liveTextForDocument(useScriptLiveTextStore.getState().calls, documentId)

beforeEach(() => useScriptLiveTextStore.getState().clear())

test('text is appended in order, a whole text starts over, and anything out of step is dropped', () => {
  const { apply } = useScriptLiveTextStore.getState()
  expect(shown('doc_a')).toBeUndefined()
  // Text that continues nothing has no beginning to attach to.
  apply(packet({ offset: 4, text: 'late' }))
  expect(shown('doc_a')).toBeUndefined()
  apply(packet({ offset: 0, text: '第一场' }))
  apply(packet({ offset: 3, text: '，清晨' }))
  expect(shown('doc_a')).toBe('第一场，清晨')
  apply(packet({ offset: 9, text: '（空隙之后）' }))
  expect(shown('doc_a')).toBe('第一场，清晨')
  apply(packet({ offset: 0, text: '重写：第一场' }))
  expect(shown('doc_a')).toBe('重写：第一场')
})

test('a document shows the calls written into it and no other document does', () => {
  const { apply, clear } = useScriptLiveTextStore.getState()
  apply(packet({ offset: 0, text: '人物小传' }))
  apply(packet({ modelCallId: 'call_b', offset: 0, text: '故事梗概' }))
  apply(packet({ modelCallId: 'call_c', documentId: 'doc_b', offset: 0, text: '第二集' }))
  expect(shown('doc_a')).toBe('人物小传\n\n故事梗概')
  expect(shown('doc_b')).toBe('第二集')
  expect(shown('doc_c')).toBeUndefined()
  clear()
  expect(shown('doc_a')).toBeUndefined()
})
