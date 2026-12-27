// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import { DocumentPlateEditor, en, type DocumentEditorLabels } from '../src/client/index.ts'

afterEach(cleanup)

const LABELS: DocumentEditorLabels = {
  formatting: en.toolbarFormatting,
  readOnly: en.toolbarReadOnly,
  bold: en.toolbarBold,
  italic: en.toolbarItalic,
  code: en.toolbarCode,
  subheading: en.toolbarSubheading,
  bulletList: en.toolbarBulletList,
  orderedList: en.toolbarOrderedList,
  quote: en.toolbarQuote,
  insert: en.slashInsert,
  recordCharacter: en.slashRecordChar,
  recordSequence: en.slashRecordSeq,
  recordEpisode: en.slashRecordEp,
  recordKindLabels: {
    char: en.recordKindChar,
    ep: en.recordKindEp,
    seq: en.recordKindSeq,
    state: en.recordKindState,
    thread: en.recordKindThread,
  },
}

describe('DocumentPlateEditor real Plate shell', () => {
  it('renders Plate formatting toolbar and protocol section/record cards from markdown', () => {
    const markdown = [
      '## Act One [sec_act1]',
      '',
      '#char 1 [ch_hero]',
      'name: Lin Xia',
      '---',
      'Walks into the rain.',
    ].join('\n')

    render(
      <DocumentPlateEditor
        ariaLabel={en.editorAriaLabel}
        content={markdown}
        format="protocol"
        labels={LABELS}
        placeholder={en.editorPlaceholder}
      />,
    )

    const toolbar = screen.getByRole('toolbar', { name: en.toolbarFormatting })
    expect(toolbar.querySelectorAll('button svg')).toHaveLength(7)
    expect(toolbar.textContent).toBe('')
    expect(screen.getByRole('button', { name: en.toolbarBold })).toBeTruthy()
    expect(screen.getByText('sec_act1')).toBeTruthy()
    expect(screen.getByText(en.recordKindChar)).toBeTruthy()
    expect(screen.getByText('ch_hero')).toBeTruthy()
  })

  it('disables toolbar buttons and shows read-only hint in readOnly mode', () => {
    render(
      <DocumentPlateEditor
        ariaLabel={en.editorAriaLabel}
        content="Read-only note"
        format="free"
        labels={LABELS}
        readOnly
        readOnlyHint="Locked"
      />,
    )

    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.toolbarBold }).disabled).toBe(true)
    expect(screen.getByText('Locked')).toBeTruthy()
  })

  // Replacing the value of a mounted slate-react editor can throw during a later render, depending on timing.
  it('mounts a new editor for externally replaced content', () => {
    const editor = (content: string) => (
      <DocumentPlateEditor ariaLabel={en.editorAriaLabel} content={content} format="protocol" labels={LABELS} />
    )
    const view = render(editor(''))
    const first = screen.getByTestId('document-plate-editor')

    view.rerender(editor('Arrived late'))

    expect(screen.getByText('Arrived late')).toBeTruthy()
    expect(screen.getByTestId('document-plate-editor')).not.toBe(first)
  })

  it('keeps the mounted editor while its own edits come back as content, and remounts on a later replacement', async () => {
    // slate-react ignores DOM selections in jsdom, which lacks `isContentEditable`.
    Object.defineProperty(HTMLElement.prototype, 'isContentEditable', {
      configurable: true,
      get(this: HTMLElement) { return this.closest('[contenteditable]')?.getAttribute('contenteditable') === 'true' },
    })
    onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, 'isContentEditable') })
    const changes: string[] = []
    let replace: (content: string) => void = () => {}
    function Controlled() {
      const [content, setContent] = useState('plain line')
      replace = setContent
      return (
        <DocumentPlateEditor
          ariaLabel={en.editorAriaLabel}
          content={content}
          format="protocol"
          labels={LABELS}
          onChange={next => {
            changes.push(next)
            setContent(next)
          }}
        />
      )
    }
    render(<Controlled />)
    const shell = screen.getByTestId('document-plate-editor')

    const text = screen.getByText('plain line').firstChild ?? screen.getByText('plain line')
    screen.getByRole('textbox', { name: en.editorAriaLabel }).focus()
    window.getSelection()?.collapse(text, 0)
    fireEvent(document, new Event('selectionchange'))
    const subheading = screen.getByRole<HTMLButtonElement>('button', { name: en.toolbarSubheading })
    await waitFor(() => { expect(subheading.disabled).toBe(false) })
    fireEvent.click(subheading)

    await waitFor(() => { expect(changes).toEqual(['### plain line']) })
    expect(screen.getByTestId('document-plate-editor')).toBe(shell)

    act(() => { replace('plain line') })
    expect(screen.getByTestId('document-plate-editor')).not.toBe(shell)
  })
})
