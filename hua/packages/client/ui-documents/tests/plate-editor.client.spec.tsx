// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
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

    expect(screen.getByRole('toolbar', { name: en.toolbarFormatting })).toBeTruthy()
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
})
