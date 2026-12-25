/** Regression tests for the Hua Client dialog and dropdown check. */

import { describe, expect, it } from 'vitest'
import {
  checkDialogControls,
  collectClientDialogControls,
  collectDialogControls,
  readDialogControlExceptions,
} from '../hua/scripts/verify-dialog-controls.ts'

const FILE = 'hua/packages/client/ui-fixture/src/client/Fixture.tsx'
const kinds = (text: string): string[] => collectDialogControls(FILE, text).map(use => `${use.line}:${use.kind}`)

describe('verify-dialog-controls', () => {
  it('accepts the current Client source with its exception list', () => {
    expect(checkDialogControls(collectClientDialogControls(), readDialogControlExceptions())).toEqual([])
  })

  it('finds native selects and every spelling of a hand-written dialog', () => {
    expect(kinds('const a = <select><option /></select>')).toEqual(['1:select'])
    expect(kinds('const a = <div role="dialog" />')).toEqual(['1:dialog'])
    expect(kinds('const a = (\n  <div role="alertdialog">x</div>\n)')).toEqual(['2:dialog'])
    expect(kinds('const a = <div role={open ? "dialog" : undefined} />')).toEqual(['1:dialog'])
    expect(kinds('const a = <dialog role="dialog" />')).toEqual(['1:dialog'])
    expect(kinds('const props = { role: "dialog" }')).toEqual(['1:dialog'])
  })

  it('ignores kit components, other roles, comments and text', () => {
    expect(kinds('// <select> role="dialog"\nconst a = <Select role="group">role="dialog"</Select>')).toEqual([])
    expect(kinds('const a = <Dialog title="dialog" />')).toEqual([])
  })

  it('rejects an unlisted use and one more than the list allows', () => {
    const uses = collectDialogControls(FILE, 'const a = <><select /><select /></>')
    expect(checkDialogControls(uses, {})).toEqual([expect.stringContaining(`${FILE}:1, 1: 2 native <select>, 0 allowed`)])
    expect(checkDialogControls(uses, { [FILE]: { select: 1 } })).toHaveLength(1)
    expect(checkDialogControls(uses, { [FILE]: { select: 2 } })).toEqual([])
  })

  it('rejects a list entry whose use has been removed', () => {
    expect(checkDialogControls([], { [FILE]: { dialog: 1 } })).toEqual([expect.stringContaining('remove the entry')])
  })
})
