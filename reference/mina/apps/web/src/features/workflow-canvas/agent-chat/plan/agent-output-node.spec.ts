import { describe, expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import { createAgentOutputTextNode } from './agent-output-node'

const videoNode = (): WorkflowCanvasNode => ({
  data: {
    config: {
      task: {
        kind: 'video_generation',
        model: 'dev-video',
        params: {},
        prompt: 'Existing prompt',
        provider: 'dev',
      },
    },
    mediaSlots: {},
    nodeType: 'video_generation',
    title: 'Existing',
  },
  id: 'node_existing',
  position: { x: 100, y: 80 },
  type: 'video_generation',
  width: 390,
})

describe('createAgentOutputTextNode', () => {
  test('creates a text node to the right of existing canvas content', () => {
    const node = createAgentOutputTextNode({
      defaultTitle: 'AI Output',
      existingNodes: [videoNode()],
      text: 'AI document text',
      title: 'Storyboard',
    })

    expect(node.type).toBe('text')
    expect(node.data.title).toBe('Storyboard')
    expect(node.position.x).toBeGreaterThan(490)
    expect(node.position.y).toBe(80)
    expect(node.width).toBe(520)
    expect(node.height).toBe(420)
    expect(node.data.nodeType).toBe('text')
    if (node.data.nodeType === 'text') {
      expect(node.data.config.text).toBe('AI document text')
    }
  })

  test('falls back to a bounded AI output title', () => {
    const node = createAgentOutputTextNode({
      defaultTitle: 'AI Output',
      existingNodes: [],
      text: 'Draft',
      title: '  ',
    })

    expect(node.data.title).toBe('AI Output')
    expect(node.position).toEqual({ x: 120, y: 120 })
  })
})
