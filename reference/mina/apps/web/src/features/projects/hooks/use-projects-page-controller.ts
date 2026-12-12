import { useEffect, useState } from 'react'
import type { DragEndEvent, DragOverEvent, DragStartEvent, UniqueIdentifier } from '@dnd-kit/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import type { ProjectWithWorkflows } from '@mina/contracts/modules/projects'
import type { WorkflowSummary } from '@mina/contracts/modules/workflows'

import { createWorkflow, deleteWorkflow, updateWorkflow } from '../../canvas/api/workflow-list.client'
import { canvasAssetScopeKeys } from '../../workflow-canvas/assets/use-canvas-asset-scope'
import { workflowKeys } from '../../workflow-canvas/api/workflow-keys'
import {
  addWorkflowToProject,
  createProject,
  createProjectFromWorkflows,
  deleteProject,
  getProjectsOverview,
  updateProject,
} from '../api/projects.client'
import { projectKeys } from '../api/project-keys'
import {
  defaultProjectName,
  dragDataFromUnknown,
  dropDataFromUnknown,
  workflowById,
} from '../domain/project-board'
import type { DeleteDialogState, NamingDialogState } from '../domain/project-board'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { saveNewCanvasGenerationChoice } from '../../agent-settings/api/agent-settings.client'
import { emptyGenerationLayerChoice, type GenerationLayerChoice } from '../../agent-settings/domain/generation-layer'

interface UseProjectsPageControllerInput {
  initialAction?: 'create-canvas' | undefined
}

export const useProjectsPageController = ({ initialAction }: UseProjectsPageControllerInput) => {
  const m = useMessages()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [activeWorkflowId, setActiveWorkflowId] = useState<UniqueIdentifier | null>(null)
  const [deleteState, setDeleteState] = useState<DeleteDialogState | null>(null)
  const [namingState, setNamingState] = useState<NamingDialogState | null>(null)
  const [overId, setOverId] = useState<UniqueIdentifier | null>(null)
  const projectsQuery = useQuery({ queryFn: getProjectsOverview, queryKey: projectKeys.overview() })
  // Series projects live in the studio: their canvases are episodes,
  // and a board of them would be a grid the user must never open.
  const projects = (projectsQuery.data?.projects ?? []).filter((project) => !project.isSeries)
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
  const ungroupedWorkflows = [...(projectsQuery.data?.ungroupedWorkflows ?? [])]
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
  const activeWorkflow = activeWorkflowId ? workflowById(projects, ungroupedWorkflows, activeWorkflowId) : undefined

  useEffect(() => {
    if (initialAction !== 'create-canvas') {
      return
    }
    setNamingState((state) => state ?? { generation: emptyGenerationLayerChoice(), kind: 'create-canvas', name: '' })
    void navigate({ replace: true, search: {}, to: '/projects' })
  }, [initialAction, navigate])

  const invalidateProjectLists = () => {
    void queryClient.invalidateQueries({ queryKey: projectKeys.overview() })
    void queryClient.invalidateQueries({ queryKey: workflowKeys.list() })
  }

  const invalidateCanvasAssetScopes = (workflowIds: string[]) => {
    for (const workflowId of workflowIds) {
      void queryClient.invalidateQueries({ queryKey: canvasAssetScopeKeys.scope(workflowId) })
    }
  }

  const createCanvasMutation = useMutation({
    mutationFn: async (input: { name: string; generation: GenerationLayerChoice }) => {
      const response = await createWorkflow({ name: input.name, nodes: [], edges: [], ...(input.generation.assistantModel ? { assistantModel: input.generation.assistantModel } : {}) })
      return { response, settingsError: await saveNewCanvasGenerationChoice(response.item.id, input.generation) }
    },
    onSuccess: ({ response, settingsError }) => {
      setNamingState(null)
      invalidateProjectLists()
      void navigate({ to: '/canvas/$workflowId', params: { workflowId: response.item.id } })
      if (settingsError) toast.error(m.projects_canvas_settings_not_saved({ reason: getErrorMessage(settingsError) }))
    },
  })
  const createEmptyProjectMutation = useMutation({
    mutationFn: (name: string) => createProject({ name, workflowIds: [] }),
    onSuccess: (response) => {
      setNamingState(null)
      invalidateProjectLists()
      void navigate({ to: '/projects/$projectId', params: { projectId: response.item.id } })
    },
  })
  const createProjectMutation = useMutation({
    mutationFn: (input: { name: string; source: WorkflowSummary; target: WorkflowSummary }) =>
      createProjectFromWorkflows({
        name: input.name,
        sourceWorkflowId: input.source.id,
        targetWorkflowId: input.target.id,
      }),
    onSuccess: (_response, input) => {
      setNamingState(null)
      invalidateCanvasAssetScopes([input.source.id, input.target.id])
      invalidateProjectLists()
    },
  })
  const addWorkflowMutation = useMutation({
    mutationFn: (input: { projectId: string; workflow: WorkflowSummary }) =>
      addWorkflowToProject(input.projectId, { workflowId: input.workflow.id }),
    onSuccess: (_response, input) => {
      void queryClient.invalidateQueries({ queryKey: projectKeys.detail(input.projectId) })
      invalidateCanvasAssetScopes([input.workflow.id])
      invalidateProjectLists()
    },
  })
  const renameProjectMutation = useMutation({
    mutationFn: (input: { projectId: string; name: string }) => updateProject(input.projectId, { name: input.name }),
    onSuccess: (_response, input) => {
      setNamingState(null)
      void queryClient.invalidateQueries({ queryKey: projectKeys.detail(input.projectId) })
      void queryClient.invalidateQueries({ queryKey: projectKeys.overview() })
    },
  })
  const renameWorkflowMutation = useMutation({
    mutationFn: (input: { workflowId: string; name: string }) => updateWorkflow(input.workflowId, { name: input.name }),
    onSuccess: () => {
      setNamingState(null)
      invalidateProjectLists()
    },
  })
  const deleteProjectMutation = useMutation({
    mutationFn: (projectId: string) => deleteProject(projectId),
    onSuccess: (_response, projectId) => {
      setDeleteState(null)
      const project = projects.find((item) => item.id === projectId)
      if (project) {
        invalidateCanvasAssetScopes(project.workflows.map((workflow) => workflow.id))
      }
      invalidateProjectLists()
    },
  })
  const deleteWorkflowMutation = useMutation({
    mutationFn: (workflowId: string) => deleteWorkflow(workflowId),
    onSuccess: () => {
      setDeleteState(null)
      invalidateProjectLists()
    },
  })

  const mutationError =
    createProjectMutation.error ??
    createEmptyProjectMutation.error ??
    createCanvasMutation.error ??
    addWorkflowMutation.error ??
    renameProjectMutation.error ??
    renameWorkflowMutation.error ??
    deleteProjectMutation.error ??
    deleteWorkflowMutation.error
  const mutationPending =
    createProjectMutation.isPending ||
    createEmptyProjectMutation.isPending ||
    createCanvasMutation.isPending ||
    addWorkflowMutation.isPending ||
    renameProjectMutation.isPending ||
    renameWorkflowMutation.isPending ||
    deleteProjectMutation.isPending ||
    deleteWorkflowMutation.isPending

  const handleCreateProjectWith = (source: WorkflowSummary, target: WorkflowSummary) => {
    if (source.id === target.id || mutationPending) {
      return
    }
    setNamingState({
      kind: 'create-project',
      name: defaultProjectName(source, target),
      source,
      target,
    })
  }

  const addWorkflowToExistingProject = (projectId: string, workflow: WorkflowSummary) => {
    if (mutationPending) {
      return
    }
    addWorkflowMutation.mutate({ projectId, workflow })
  }

  const submitNamingDialog = () => {
    if (!namingState || mutationPending) {
      return
    }
    const name = namingState.name.trim()
    if (!name) {
      return
    }
    if (namingState.kind === 'create-canvas') {
      createCanvasMutation.mutate({ generation: namingState.generation, name })
      return
    }
    if (namingState.kind === 'create-empty-project') {
      createEmptyProjectMutation.mutate(name)
      return
    }
    if (namingState.kind === 'create-project') {
      createProjectMutation.mutate({ name, source: namingState.source, target: namingState.target })
      return
    }
    if (namingState.kind === 'rename-project') {
      renameProjectMutation.mutate({ projectId: namingState.project.id, name })
      return
    }
    renameWorkflowMutation.mutate({ workflowId: namingState.workflow.id, name })
  }

  const confirmDelete = () => {
    if (!deleteState || mutationPending) {
      return
    }
    if (deleteState.kind === 'project') {
      deleteProjectMutation.mutate(deleteState.id)
      return
    }
    deleteWorkflowMutation.mutate(deleteState.id)
  }

  const handleDragStart = ({ active }: DragStartEvent) => {
    setActiveWorkflowId(active.id)
  }

  const handleDragOver = ({ over }: DragOverEvent) => {
    setOverId(over?.id ?? null)
  }

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveWorkflowId(null)
    setOverId(null)
    const source = dragDataFromUnknown(active.data.current)?.workflow
    const drop = dropDataFromUnknown(over?.data.current)
    if (!source || !drop || mutationPending) {
      return
    }
    if (drop.type === 'project') {
      addWorkflowToExistingProject(drop.project.id, source)
      return
    }
    if (source.id === drop.workflow.id) {
      return
    }
    handleCreateProjectWith(source, drop.workflow)
  }

  const handleDragCancel = () => {
    setActiveWorkflowId(null)
    setOverId(null)
  }

  return {
    activeWorkflow,
    deleteError: deleteProjectMutation.error ?? deleteWorkflowMutation.error,
    deletePending: deleteProjectMutation.isPending || deleteWorkflowMutation.isPending,
    deleteState,
    mutationError,
    mutationPending,
    namingError: createCanvasMutation.error ?? createEmptyProjectMutation.error ?? createProjectMutation.error ?? renameProjectMutation.error ?? renameWorkflowMutation.error,
    namingPending: createCanvasMutation.isPending || createEmptyProjectMutation.isPending || createProjectMutation.isPending || renameProjectMutation.isPending || renameWorkflowMutation.isPending,
    namingState,
    overId,
    projects,
    projectsQuery,
    ungroupedWorkflows,
    addWorkflowToExistingProject,
    closeDeleteDialog: () => setDeleteState(null),
    closeNamingDialog: () => setNamingState(null),
    confirmDelete,
    handleDragCancel,
    handleDragEnd,
    handleDragOver,
    handleDragStart,
    openCreateCanvasDialog: () => setNamingState({ generation: emptyGenerationLayerChoice(), kind: 'create-canvas', name: '' }),
    /** Opens the create dialog with a name already in it — a search that found nothing becomes the canvas it named. */
    openCreateCanvasDialogNamed: (name: string) => setNamingState({ generation: emptyGenerationLayerChoice(), kind: 'create-canvas', name }),
    openCreateProjectDialog: () => setNamingState({ kind: 'create-empty-project', name: '' }),
    openDeleteProjectDialog: (project: ProjectWithWorkflows) => setDeleteState({ id: project.id, kind: 'project', name: project.name }),
    openDeleteWorkflowDialog: (workflow: WorkflowSummary) => setDeleteState({ id: workflow.id, kind: 'workflow', name: workflow.name }),
    openRenameProjectDialog: (project: ProjectWithWorkflows) => setNamingState({ kind: 'rename-project', name: project.name, project }),
    openRenameWorkflowDialog: (workflow: WorkflowSummary) => setNamingState({ kind: 'rename-workflow', name: workflow.name, workflow }),
    setNamingName: (name: string) => setNamingState((state) => state ? { ...state, name } : state),
    setNamingGeneration: (generation: GenerationLayerChoice) =>
      setNamingState((state) => state?.kind === 'create-canvas' ? { ...state, generation } : state),
    submitNamingDialog,
  }
}
