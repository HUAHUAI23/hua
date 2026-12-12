import { useCallback } from 'react'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import { createWorkflowCanvasNode } from '../../domain/canvas-node-types'
import { getWorkflowNodesBoundsUnion } from '../../domain/canvas-node-geometry'
import { selectWorkflowCanvasNodes } from '../../store/canvas-selection-actions'
import { useCanvasStore } from '../../store/canvas-store'

const INSERT_MARGIN_X = 140
const TEXT_NODE_HEIGHT = 420
const TEXT_NODE_WIDTH = 520

export interface CreateAgentOutputTextNodeInput {
  defaultTitle: string
  existingNodes: readonly WorkflowCanvasNode[]
  text: string
  title: string
}

export interface InsertAgentOutputTextNodeInput {
  defaultTitle: string
  text: string
  title: string
}

const normalizeTitle = (value: string, defaultTitle: string): string => {
  const title = value.trim()
  const fallback = defaultTitle.trim() || 'Output'
  return title.length > 0 ? title.slice(0, 80) : fallback.slice(0, 80)
}

export const createAgentOutputTextNode = ({
  defaultTitle,
  existingNodes,
  text,
  title,
}: CreateAgentOutputTextNodeInput): WorkflowCanvasNode => {
  const existingMap = new Map(existingNodes.map((node) => [node.id, node]))
  const bounds = getWorkflowNodesBoundsUnion(existingNodes, existingMap)
  const node = createWorkflowCanvasNode('text', existingNodes.length)
  node.position = {
    x: bounds ? bounds.right + INSERT_MARGIN_X : 120,
    y: bounds ? bounds.top : 120,
  }
  node.width = TEXT_NODE_WIDTH
  node.height = TEXT_NODE_HEIGHT
  node.data.title = normalizeTitle(title, defaultTitle)
  if (node.data.nodeType === 'text') {
    node.data.config.text = text
  }
  return node
}

export const useInsertAgentOutputTextNode = () => {
  const insertPlanSubgraph = useCanvasStore((state) => state.insertPlanSubgraph)
  const nodes = useCanvasStore((state) => state.nodes)

  return useCallback((input: InsertAgentOutputTextNodeInput): string | undefined => {
    const node = createAgentOutputTextNode({
      defaultTitle: input.defaultTitle,
      existingNodes: nodes,
      text: input.text,
      title: input.title,
    })
    const [nodeId] = insertPlanSubgraph({ edges: [], nodes: [node] }).insertedNodeIds
    if (nodeId) {
      selectWorkflowCanvasNodes([nodeId])
    }
    return nodeId
  }, [insertPlanSubgraph, nodes])
}
