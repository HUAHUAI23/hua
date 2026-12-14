import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NoteCard } from '../src/client/NoteCard.tsx'

describe('sample-notes tool card replay', () => {
  it('renders the recorded tool-result metadata without a Host request', () => {
    const markup = renderToStaticMarkup(createElement(NoteCard, {
      phase: 'result',
      block: {
        meta: { presentationMeta: { version: 1, action: 'added', notes: [{ id: 'call-1', text: 'Remember this' }] } },
        content: [{ type: 'text', text: 'Saved note call-1.' }],
      },
      t: (key: string) => key,
    } as never))

    expect(markup).toContain('card.added')
    expect(markup).toContain('Remember this')
  })
})
