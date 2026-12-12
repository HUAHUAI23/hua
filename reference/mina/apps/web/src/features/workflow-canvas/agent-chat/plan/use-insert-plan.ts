import { useCallback, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AgentPlanRecord } from '@mina/contracts/modules/agent/plan-graph'
import type { CanvasSection } from '@mina/contracts/modules/canvas'

import { useCanvasStore } from '../../store/canvas-store'
import { createSectionGroupNode, findSectionGroup } from '../../domain/canvas-sections'
import { exportWorkflowYjsSnapshot } from '../../sync/yjs/yjs-snapshot'
import { getWorkflowYjsRuntimeForWorkflow } from '../../sync/yjs/workflow-yjs-store'
import { workflowPlanProjectionKey } from '../../sync/yjs/yjs-document'
import { agentKeys } from '../api/chat-keys'
import { getAgentPlan } from '../api/agent-client'
import {
  planItemsToCanvasInsert,
  type PlanInsertReport,
} from './plan-graph-to-canvas'
import type { PlanSubgraphUpsertReport } from '../../sync/yjs/workflow-yjs-commands'

export const useAgentPlan = (planId: string) =>
  useQuery({
    queryFn: async () => (await getAgentPlan(planId)).item,
    queryKey: agentKeys.plan(planId),
    staleTime: 60_000,
  })

export interface InsertPlanResult {
  alreadyProjectedItemKeys: string[]
  insertedNodeIds: string[]
  report: PlanInsertReport
  upsert: PlanSubgraphUpsertReport
}

export interface InsertPlanOptions {
  autoProject?: boolean | undefined
}

/**
 * Inserts compiled plan items into the canvas as one local Yjs
 * transaction (a single undo step and a single collaborative update).
 */
export const useInsertPlanItems = (section?: CanvasSection, sectionTitle = 'Section') => {
  const insertPlanSubgraph = useCanvasStore((state) => state.insertPlanSubgraph)
  const workflowId = useCanvasStore((state) => state.workflowId)
  // Callers build the descriptor inline, so it is a fresh object on every
  // render. Rebuilding it from its two fields keeps this callback's identity
  // stable — an unstable one re-fires the auto-projection effect forever.
  const sectionKind = section?.kind
  const sectionEpisodeId = section?.episodeId
  const targetSection = useMemo<CanvasSection | undefined>(
    () => sectionKind && sectionEpisodeId ? { episodeId: sectionEpisodeId, kind: sectionKind } : undefined,
    [sectionEpisodeId, sectionKind],
  )

  return useCallback((
    plan: AgentPlanRecord,
    itemKeys?: readonly string[],
    options: InsertPlanOptions = {},
  ): InsertPlanResult => {
    const graphItems = plan.planGraph?.items ?? []
    const readCurrentCanvas = () => {
      const runtime = workflowId ? getWorkflowYjsRuntimeForWorkflow(workflowId) : undefined
      return runtime ? exportWorkflowYjsSnapshot(runtime.y) : useCanvasStore.getState()
    }
    const { nodes: currentNodes, shotBindings } = readCurrentCanvas()
    const existingSection = targetSection ? findSectionGroup(currentNodes, targetSection) : undefined
    const sectionNode = targetSection
      ? existingSection ?? createSectionGroupNode(targetSection, sectionTitle, currentNodes.length, currentNodes)
      : undefined
    const sectionNodeId = sectionNode?.id
    const conversion = planItemsToCanvasInsert(
      graphItems,
      sectionNode && !existingSection ? [...currentNodes, sectionNode] : currentNodes,
      { projectionId: plan.id, shotBindings, ...(itemKeys ? { itemKeys } : {}), ...(sectionNodeId ? { sectionNodeId } : {}) },
    )
    const upsert = insertPlanSubgraph({
      completeItemIdentityKeys: conversion.report.completeItemIdentityKeys,
      ...(options.autoProject && targetSection
        ? {
            autoProjection: {
              key: workflowPlanProjectionKey(plan.id, targetSection),
              planCreatedAt: plan.createdAt,
            },
          }
        : {}),
      edges: conversion.edges,
      nodes: conversion.nodes,
      ...(sectionNode ? { sectionNode } : {}),
      shotBindings: conversion.report.shotBindings,
    })
    return {
      alreadyProjectedItemKeys:
        upsert.projectionDisposition === 'already_projected' || upsert.projectionDisposition === 'legacy_observed'
          ? conversion.report.insertedItemKeys
          : [],
      insertedNodeIds: upsert.insertedNodeIds,
      report: conversion.report,
      upsert,
    }
  }, [insertPlanSubgraph, sectionTitle, targetSection, workflowId])
}
