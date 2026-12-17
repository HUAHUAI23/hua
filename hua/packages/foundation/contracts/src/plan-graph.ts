/** CHN 计划图的跨镜头校验。阻塞报告可读取，整图通过插入校验后才可交给 CNV。 */

import { z } from 'zod'
import type { MediaSlotName } from './canvas.ts'
import {
  isPlanItemBlocked, planItemIdentityKey, PlanItemSchema,
  type PlanEdge, type PlanItemIdentity, type PlanNode, type PlanNodeKey,
} from './plan-item.ts'

interface Vertex {
  node: PlanNode
  identity: PlanItemIdentity
  index: number
  occupied: Set<string>
  incoming: number
  downstream: Vertex[]
}

function position(slot: MediaSlotName, order: number): string {
  return slot === 'firstFrame' || slot === 'lastFrame' ? slot : `${slot}:${order}`
}

function connect(edge: PlanEdge, source: Vertex, target: Vertex): string | undefined {
  if (edge.kind === 'reference') return
  const from = source.node.nodeType
  const to = target.node.nodeType
  if (edge.kind === 'continuation') {
    if (from !== 'video_generation' || to !== 'video_generation' || source.index >= target.index
      || source.identity.documentId !== target.identity.documentId) {
      return 'Continuation requires a video from an earlier shot of the same document.'
    }
  } else {
    const slot = edge.targetSlot
    if (to === 'text' || (to === 'image_generation') !== (slot === 'inputImages')) {
      return 'Media edge slot does not match the target node.'
    }
    if (from === 'text' || slot === 'referenceAudios' || (from === 'video_generation') !== (slot === 'referenceVideos')) {
      return 'Media edge slot does not match the source output.'
    }
  }
  const input = edge.kind === 'continuation' ? 'firstFrame' : position(edge.targetSlot, edge.order)
  if (target.occupied.has(input)) return 'Plan input position is already occupied.'
  target.occupied.add(input)
  source.downstream.push(target)
  target.incoming++
}

function hasCycle(vertices: Map<PlanNodeKey, Vertex>): boolean {
  const ready = [...vertices.values()].filter(vertex => vertex.incoming === 0)
  for (const vertex of ready) {
    for (const next of vertex.downstream) {
      next.incoming--
      if (next.incoming === 0) ready.push(next)
    }
  }
  return ready.length !== vertices.size
}

/** 按分镜顺序保存。镜头身份与节点键在整图内唯一，媒体与接续依赖必须无环。 */
export const PlanGraphSchema = z.strictObject({
  items: z.array(PlanItemSchema).min(1),
}).superRefine(({ items }, ctx) => {
  const identities = new Set<string>()
  const vertices = new Map<PlanNodeKey, Vertex>()
  for (const [index, item] of items.entries()) {
    const identity = planItemIdentityKey(item.identity)
    if (identities.has(identity)) {
      ctx.addIssue({ code: 'custom', path: ['items', index, 'identity'], message: 'Duplicate shot identity.' })
    }
    identities.add(identity)
    for (const [i, node] of item.nodes.entries()) {
      const path = ['items', index, 'nodes', i]
      if (vertices.has(node.key)) {
        ctx.addIssue({ code: 'custom', path: [...path, 'key'], message: 'Duplicate plan node key.' })
        continue
      }
      const occupied = new Set<string>()
      if (node.nodeType !== 'text') {
        for (const [j, binding] of node.bindings.entries()) {
          const input = position(binding.slot, binding.order)
          if (occupied.has(input)) {
            ctx.addIssue({ code: 'custom', path: [...path, 'bindings', j], message: 'Duplicate binding position.' })
          }
          occupied.add(input)
        }
      }
      vertices.set(node.key, { node, identity: item.identity, index, occupied, incoming: 0, downstream: [] })
    }
  }
  for (const [index, item] of items.entries()) {
    for (const [i, edge] of item.edges.entries()) {
      const source = vertices.get(edge.source)
      const target = vertices.get(edge.target)
      const path = ['items', index, 'edges', i]
      if (!source || !target || target.index !== index) {
        ctx.addIssue({ code: 'custom', path, message: 'Edge requires an existing source and a target in this shot.' })
        continue
      }
      const message = connect(edge, source, target)
      if (message) ctx.addIssue({ code: 'custom', path, message })
    }
  }
  if (hasCycle(vertices)) ctx.addIssue({ code: 'custom', path: ['items'], message: 'Plan dependencies contain a cycle.' })
})

/** 只要一镜有阻塞引用或错误，整图不可插入。 */
export const InsertablePlanGraphSchema = PlanGraphSchema.refine(graph => !graph.items.some(isPlanItemBlocked), {
  message: 'Resolve all blocked shots before insertion.', path: ['items'],
})

/** 可供逐镜审阅的计划图。 */
export type PlanGraph = z.infer<typeof PlanGraphSchema>
