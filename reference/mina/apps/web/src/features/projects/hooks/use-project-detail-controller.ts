import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { WorkflowSummary } from '@mina/contracts/modules/workflows'

import { createWorkflow, deleteWorkflow, updateWorkflow } from '../../canvas/api/workflow-list.client'
import { canvasAssetScopeKeys } from '../../workflow-canvas/assets/use-canvas-asset-scope'
import { workflowKeys } from '../../workflow-canvas/api/workflow-keys'
import { addWorkflowToProject, getProject, removeWorkflowFromProject } from '../api/projects.client'
import { listEpisodes, updateEpisode } from '../../series-studio/api/episodes.client'
import { projectKeys } from '../api/project-keys'
import type { DeleteDialogState, NamingDialogState } from '../domain/project-board'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { saveNewCanvasGenerationChoice } from '../../agent-settings/api/agent-settings.client'
import { emptyGenerationLayerChoice, type GenerationLayerChoice } from '../../agent-settings/domain/generation-layer'

export const useProjectDetailController = (projectId: string) => {
  const m = useMessages()
  const queryClient = useQueryClient()
  const [deleteState, setDeleteState] = useState<DeleteDialogState | null>(null)
  const [namingState, setNamingState] = useState<NamingDialogState | null>(null)
  const projectQuery = useQuery({
    queryFn: () => getProject(projectId),
    queryKey: projectKeys.detail(projectId),
  })
  const episodesQuery = useQuery({
    queryFn: () => listEpisodes(projectId),
    queryKey: ['projects', projectId, 'episodes'],
    select: (response) => response.items,
  })
  const episodeByWorkflowId = new Map((episodesQuery.data ?? []).map((episode) => [episode.workflowId, episode]))
  const project = projectQuery.data?.item

  const invalidateProjectDetail = () => {
    void queryClient.invalidateQueries({ queryKey: projectKeys.detail(projectId) })
    void queryClient.invalidateQueries({ queryKey: projectKeys.overview() })
    void queryClient.invalidateQueries({ queryKey: workflowKeys.list() })
  }

  const invalidateCanvasAssetScope = (workflowId: string) => {
    void queryClient.invalidateQueries({ queryKey: canvasAssetScopeKeys.scope(workflowId) })
  }

  const removeWorkflowMutation = useMutation({
    mutationFn: (workflow: WorkflowSummary) => removeWorkflowFromProject(projectId, workflow.id),
    onSuccess: (_response, workflow) => {
      invalidateCanvasAssetScope(workflow.id)
      invalidateProjectDetail()
    },
  })
  const createProjectCanvasMutation = useMutation({
    mutationFn: async (input: { name: string; generation: GenerationLayerChoice }) => {
      const workflow = await createWorkflow({ name: input.name, nodes: [], edges: [], ...(input.generation.assistantModel ? { assistantModel: input.generation.assistantModel } : {}) })
      await addWorkflowToProject(projectId, { workflowId: workflow.item.id })
      return { workflow, settingsError: await saveNewCanvasGenerationChoice(workflow.item.id, input.generation) }
    },
    onSuccess: ({ settingsError }) => {
      setNamingState(null)
      invalidateProjectDetail()
      if (settingsError) toast.error(m.projects_canvas_settings_not_saved({ reason: getErrorMessage(settingsError) }))
    },
  })
  const renameWorkflowMutation = useMutation({
    mutationFn: (input: { workflowId: string; name: string }) => updateWorkflow(input.workflowId, { name: input.name }),
    onSuccess: () => {
      setNamingState(null)
      invalidateProjectDetail()
    },
  })
  const renameEpisodeMutation = useMutation({
    mutationFn: (input: { episodeId: string; title: string }) => updateEpisode(input.episodeId, { title: input.title }),
    onSuccess: () => {
      setNamingState(null)
      invalidateProjectDetail()
      void queryClient.invalidateQueries({ queryKey: ['projects', projectId, 'episodes'] })
    },
  })
  const deleteWorkflowMutation = useMutation({
    mutationFn: (workflowId: string) => deleteWorkflow(workflowId),
    onSuccess: () => {
      setDeleteState(null)
      invalidateProjectDetail()
    },
  })

  const mutationError =
    createProjectCanvasMutation.error ??
    removeWorkflowMutation.error ??
    renameWorkflowMutation.error ??
    renameEpisodeMutation.error ??
    deleteWorkflowMutation.error
  const mutationPending =
    createProjectCanvasMutation.isPending ||
    removeWorkflowMutation.isPending ||
    renameWorkflowMutation.isPending ||
    renameEpisodeMutation.isPending ||
    deleteWorkflowMutation.isPending

  const submitNamingDialog = () => {
    if (!namingState || mutationPending) {
      return
    }
    const name = namingState.name.trim()
    if (!name) {
      return
    }
    if (namingState.kind === 'create-canvas') {
      createProjectCanvasMutation.mutate({ generation: namingState.generation, name })
      return
    }
    if (namingState.kind !== 'rename-workflow') {
      return
    }
    const episode = episodeByWorkflowId.get(namingState.workflow.id)
    if (episode) {
      renameEpisodeMutation.mutate({ episodeId: episode.id, title: name })
    } else {
      renameWorkflowMutation.mutate({ workflowId: namingState.workflow.id, name })
    }
  }

  const confirmDelete = () => {
    if (!deleteState || deleteState.kind !== 'workflow' || mutationPending) {
      return
    }
    deleteWorkflowMutation.mutate(deleteState.id)
  }

  const removeWorkflow = (workflow: WorkflowSummary) => {
    if (!removeWorkflowMutation.isPending) {
      removeWorkflowMutation.mutate(workflow)
    }
  }

  return {
    episodeByWorkflowId,
    deleteError: deleteWorkflowMutation.error,
    deletePending: deleteWorkflowMutation.isPending,
    deleteState,
    mutationError,
    mutationPending,
    namingError: createProjectCanvasMutation.error ?? renameWorkflowMutation.error ?? renameEpisodeMutation.error,
    namingPending: createProjectCanvasMutation.isPending || renameWorkflowMutation.isPending || renameEpisodeMutation.isPending,
    namingState,
    project,
    projectQuery,
    closeDeleteDialog: () => setDeleteState(null),
    closeNamingDialog: () => setNamingState(null),
    confirmDelete,
    openCreateCanvasDialog: () => setNamingState({ generation: emptyGenerationLayerChoice(), kind: 'create-canvas', name: '' }),
    openDeleteWorkflowDialog: (workflow: WorkflowSummary) => setDeleteState({ id: workflow.id, kind: 'workflow', name: workflow.name }),
    openRenameWorkflowDialog: (workflow: WorkflowSummary) => setNamingState({ kind: 'rename-workflow', name: episodeByWorkflowId.get(workflow.id)?.title ?? workflow.name, workflow }),
    removeWorkflow,
    setNamingName: (name: string) => setNamingState((state) => state ? { ...state, name } : state),
    setNamingGeneration: (generation: GenerationLayerChoice) =>
      setNamingState((state) => state?.kind === 'create-canvas' ? { ...state, generation } : state),
    submitNamingDialog,
  }
}
