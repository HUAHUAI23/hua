import { describe, expect, test } from 'bun:test'

import { scopeForFocusedSection } from './canvas-dom-scope'

describe('canvas DOM scope', () => {
  test('redirects root interactions into the focused section', () => {
    expect(scopeForFocusedSection({ scope: 'root' }, 'section_1')).toEqual({
      scope: 'node_group',
      scopeNodeId: 'section_1',
    })
  })

  test('preserves an explicit node scope and unfocused root scope', () => {
    expect(scopeForFocusedSection({ scope: 'node_group', scopeNodeId: 'group_1' }, 'section_1')).toEqual({
      scope: 'node_group',
      scopeNodeId: 'group_1',
    })
    expect(scopeForFocusedSection({ scope: 'root' }, undefined)).toEqual({ scope: 'root' })
  })
})
