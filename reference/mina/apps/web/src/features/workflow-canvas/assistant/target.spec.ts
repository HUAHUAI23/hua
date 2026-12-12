import { describe, expect, it } from 'bun:test'

import { pinnedTargetLost, referencedNodeIds, resolveAssistantTarget, sameAssistantTarget } from './target'

const existing = (...ids: string[]) => (id: string) => ids.includes(id)

describe('resolveAssistantTarget', () => {
  it('is the canvas when nothing is selected', () => {
    expect(resolveAssistantTarget({ nodeExists: existing('a'), pinned: undefined, selectedNodeIds: [] })).toEqual({ kind: 'canvas' })
  })

  it('is the node when exactly one is selected', () => {
    expect(resolveAssistantTarget({ nodeExists: existing('a'), pinned: undefined, selectedNodeIds: ['a'] })).toEqual({ kind: 'node', nodeId: 'a' })
  })

  it('is the selection when several are selected', () => {
    expect(resolveAssistantTarget({ nodeExists: existing('a', 'b'), pinned: undefined, selectedNodeIds: ['a', 'b'] }))
      .toEqual({ kind: 'selection', nodeIds: ['a', 'b'] })
  })

  it('ignores selected ids that are no longer on the canvas', () => {
    expect(resolveAssistantTarget({ nodeExists: existing('a'), pinned: undefined, selectedNodeIds: ['a', 'gone'] }))
      .toEqual({ kind: 'node', nodeId: 'a' })
  })

  it('keeps a pinned node while it exists, whatever is selected', () => {
    expect(resolveAssistantTarget({ nodeExists: existing('a', 'b'), pinned: { kind: 'node', nodeId: 'a' }, selectedNodeIds: ['b'] }))
      .toEqual({ kind: 'node', nodeId: 'a' })
  })

  it('falls back to the selection when the pinned node was deleted', () => {
    expect(resolveAssistantTarget({ nodeExists: existing('b'), pinned: { kind: 'node', nodeId: 'a' }, selectedNodeIds: ['b'] }))
      .toEqual({ kind: 'node', nodeId: 'b' })
  })

  it('keeps a pinned canvas and a pinned draft', () => {
    expect(resolveAssistantTarget({ nodeExists: existing('a'), pinned: { kind: 'canvas' }, selectedNodeIds: ['a'] })).toEqual({ kind: 'canvas' })
    expect(resolveAssistantTarget({ nodeExists: existing('a'), pinned: { kind: 'draft' }, selectedNodeIds: ['a'] })).toEqual({ kind: 'draft' })
  })

  it('narrows a pinned selection to the nodes still present', () => {
    expect(resolveAssistantTarget({ nodeExists: existing('a', 'c'), pinned: { kind: 'selection', nodeIds: ['a', 'b', 'c'] }, selectedNodeIds: [] }))
      .toEqual({ kind: 'selection', nodeIds: ['a', 'c'] })
    expect(resolveAssistantTarget({ nodeExists: existing('a'), pinned: { kind: 'selection', nodeIds: ['a', 'b'] }, selectedNodeIds: [] }))
      .toEqual({ kind: 'node', nodeId: 'a' })
  })
})

describe('target helpers', () => {
  it('knows when a pin lost what it pointed at', () => {
    expect(pinnedTargetLost({ kind: 'node', nodeId: 'a' }, existing())).toBe(true)
    expect(pinnedTargetLost({ kind: 'node', nodeId: 'a' }, existing('a'))).toBe(false)
    expect(pinnedTargetLost({ kind: 'draft' }, existing())).toBe(false)
    expect(pinnedTargetLost(undefined, existing())).toBe(false)
  })

  it('compares targets by content', () => {
    expect(sameAssistantTarget({ kind: 'selection', nodeIds: ['a', 'b'] }, { kind: 'selection', nodeIds: ['a', 'b'] })).toBe(true)
    expect(sameAssistantTarget({ kind: 'node', nodeId: 'a' }, { kind: 'node', nodeId: 'b' })).toBe(false)
    expect(sameAssistantTarget({ kind: 'canvas' }, { kind: 'draft' })).toBe(false)
  })

  it('references the selected nodes in a canvas-thread message', () => {
    expect(referencedNodeIds({ kind: 'selection', nodeIds: ['a', 'b'] })).toEqual(['a', 'b'])
    expect(referencedNodeIds({ kind: 'node', nodeId: 'a' })).toEqual(['a'])
    expect(referencedNodeIds({ kind: 'canvas' })).toEqual([])
  })
})
