import { expect, test } from 'bun:test'
import { compactScriptReferences } from './reference-compaction'
import type { ScriptCurrentSectionContext } from './context-assembler'

test('reference compaction removes exact repeats without changing text, versions or cross-episode context', () => {
  const content = '原稿\n保留空格与标点 😀'.repeat(4000)
  const one: ScriptCurrentSectionContext = { documentId: 'doc-one', sectionId: 'body', docType: 'step_result', episodeNumber: 1, content,
    source: { stage: 3, step: 1, checkpointId: 'checkpoint', documentId: 'doc-one', version: 1, title: 'Reference', purpose: 'reference' } }
  const two = { ...one, documentId: 'doc-two', episodeNumber: 2 }
  const revised = { ...one, source: { ...one.source!, version: 2 } }
  const references = [one, structuredClone(one), two, revised]
  const compact = compactScriptReferences(references)
  expect(compact).toEqual([one, two, revised])
  expect(compact[0]).toBe(one)
  expect(compact.every(item => item.content === content)).toBe(true)
  expect(references).toHaveLength(4)
  expect(compactScriptReferences(compact)).toBe(compact)
  console.log('SCRIPT_REFERENCE_COMPACTION', JSON.stringify({ originalJsonBytes: Buffer.byteLength(JSON.stringify(references)),
    compactJsonBytes: Buffer.byteLength(JSON.stringify(compact)), originalReferences: 4, retainedReferences: 3,
    note: 'Exact duplicate synthetic reference only; no tokenizer or semantic compression.' }))
})
