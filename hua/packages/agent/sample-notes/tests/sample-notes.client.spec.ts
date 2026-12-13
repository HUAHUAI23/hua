import { describe, expect, it } from 'vitest'
import { readPresentation } from '../src/client/presentation.ts'

describe('sample-notes card projection', () => {
  it('reads the versioned metadata recorded with a tool result', () => {
    expect(readPresentation({
      version: 1,
      action: 'added',
      notes: [{ id: 'call-1', text: 'Remember this' }],
    })).toEqual({
      version: 1,
      action: 'added',
      notes: [{ id: 'call-1', text: 'Remember this' }],
    })
  })

  it('rejects missing and unsupported presentation metadata for replay fallback', () => {
    expect(readPresentation(null)).toBeNull()
    expect(readPresentation({ version: 2, action: 'added', notes: [] })).toBeNull()
    expect(readPresentation({ version: 1, action: 'updated', notes: [] })).toBeNull()
    expect(readPresentation({ version: 1, action: 'added', notes: [{ id: 1, text: 'bad' }] })).toBeNull()
    expect(readPresentation({ version: 1, action: 'added', notes: [null] })).toBeNull()
  })
})
