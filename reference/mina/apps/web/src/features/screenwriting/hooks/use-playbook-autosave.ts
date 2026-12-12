import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  scriptWorkflowReadinessIssues,
  validateWorkflowStructure,
  type PlaybookStage,
  type ScriptPlaybookEditorWorkflow,
  type ScriptPlaybookModule,
  type ScriptPlaybookModuleSummary,
} from '@mina/contracts/modules/screenwriting'

import { ApiClientError } from '../../../lib/http'
import { screenwritingClient } from '../api/screenwriting.client'
import { screenwritingKeys } from '../api/keys'
import { moduleSummaryOf } from '../domain/module-library'

/** How long typing may pause before the edit is saved. */
export const PLAYBOOK_AUTOSAVE_DELAY_MS = 1_000
/** How many structural edits can be undone in one editing session. */
const UNDO_LIMIT = 50

export type PlaybookSaveState = 'saved' | 'pending' | 'saving' | 'failed' | 'conflict'

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
const isConflict = (error: unknown) => error instanceof ApiClientError && error.code === 'SCRIPT_PLAYBOOK_VERSION_CONFLICT'

/**
 * The method editor's working copy. Every edit lands in a local draft and is
 * saved on its own after a short pause, one save at a time, each answered with
 * the method's new revision. A save from another window is detected by that
 * revision and reloads the method instead of overwriting it. Structural edits
 * (steps, references, modules) can be undone for the session.
 */
export function usePlaybookAutosave(playbookId: string, readOnly: boolean) {
  const queryClient = useQueryClient()
  const workflow = useQuery({
    queryKey: screenwritingKeys.workflow(playbookId),
    queryFn: ({ signal }) => screenwritingClient.playbooks.workflow(playbookId, signal),
  })
  const [stages, setStages] = useState<PlaybookStage[]>()
  const [module, setModule] = useState<ScriptPlaybookModule>()
  const [state, setState] = useState<PlaybookSaveState>('saved')
  const [undoDepth, setUndoDepth] = useState(0)
  const revision = useRef<number | undefined>(undefined)
  const savedStages = useRef(new Map<number, PlaybookStage>())
  const savedModule = useRef<ScriptPlaybookModule | undefined>(undefined)
  const latest = useRef({ stages, module })
  latest.current = { stages, module }
  const undo = useRef<PlaybookStage[][]>([])
  const timer = useRef<number | undefined>(undefined)
  const queue = useRef<Promise<void>>(Promise.resolve())
  /** Schedules another save when edits arrived while one was in flight. */
  const scheduleAgain = useRef<() => void>(() => undefined)

  const load = useCallback((data: ScriptPlaybookEditorWorkflow) => {
    revision.current = data.revision
    savedStages.current = new Map(data.stages.map(stage => [stage.stage, structuredClone(stage)]))
    setStages(structuredClone(data.stages))
    undo.current = []
    setUndoDepth(0)
  }, [])

  // The server copy replaces the draft only when nothing local is waiting to be saved.
  useEffect(() => {
    if (!workflow.data) return
    const local = latest.current.stages
    const unsaved = local?.some(stage => !same(stage, savedStages.current.get(stage.stage)))
    if (!local || (!unsaved && workflow.data.revision !== revision.current)) load(workflow.data)
  }, [load, workflow.data])

  const writeCache = useCallback((change: (data: ScriptPlaybookEditorWorkflow) => ScriptPlaybookEditorWorkflow) => {
    queryClient.setQueryData<ScriptPlaybookEditorWorkflow>(screenwritingKeys.workflow(playbookId), data => data ? change(data) : data)
  }, [playbookId, queryClient])

  /** Replaces the draft with the method on the server, keeping the open module in step with it. */
  const reload = useCallback(async () => {
    const fresh = await queryClient.fetchQuery({ queryKey: screenwritingKeys.workflow(playbookId),
      queryFn: ({ signal }) => screenwritingClient.playbooks.workflow(playbookId, signal), staleTime: 0 })
    load(fresh)
    const open = latest.current.module
    if (open) {
      const response = await screenwritingClient.playbooks.module(playbookId, fresh.locale, open.key).catch(() => undefined)
      savedModule.current = response?.item
      setModule(response?.item ? structuredClone(response.item) : undefined)
    }
  }, [load, playbookId, queryClient])

  /** Another window saved first: show its version instead of overwriting it, and say so. */
  const reloadAfterConflict = useCallback(async () => {
    await reload()
    setState('conflict')
  }, [reload])

  /** Saves every pending edit now, in order; resolves when the method on the server matches the draft. */
  const flush = useCallback((): Promise<void> => {
    window.clearTimeout(timer.current)
    if (readOnly) return queue.current
    const run = queue.current.then(async () => {
      const { stages: draft, module: openModule } = latest.current
      const dirtyStages = (draft ?? []).filter(stage => !same(stage, savedStages.current.get(stage.stage)))
      const dirtyModule = openModule && !same(openModule, savedModule.current) ? openModule : undefined
      // An edit that ended where it started leaves nothing to save; the draft is saved as it stands.
      if (!dirtyStages.length && !dirtyModule) { setState('saved'); return }
      setState('saving')
      try {
        // A module is saved before the stages that may already name it.
        if (dirtyModule) {
          const response = await screenwritingClient.playbooks.saveModule(playbookId, dirtyModule, revision.current)
          savedModule.current = dirtyModule
          if (response.revision) revision.current = response.revision
          queryClient.setQueryData(screenwritingKeys.module(playbookId, dirtyModule.key), response)
          writeCache(data => ({ ...data, revision: revision.current ?? data.revision,
            modules: data.modules.map(item => item.key === dirtyModule.key ? moduleSummaryOf(dirtyModule) : item) }))
        }
        for (const stage of dirtyStages) {
          const response = await screenwritingClient.playbooks.saveStage(playbookId, stage, revision.current)
          savedStages.current.set(stage.stage, stage)
          if (response.revision) revision.current = response.revision
          writeCache(data => ({ ...data, revision: revision.current ?? data.revision,
            stages: data.stages.map(item => item.stage === stage.stage ? response.item : item) }))
        }
        const { stages: after, module: afterModule } = latest.current
        const remaining = (after ?? []).some(stage => !same(stage, savedStages.current.get(stage.stage)))
          || Boolean(afterModule && !same(afterModule, savedModule.current))
        setState(remaining ? 'pending' : 'saved')
        if (remaining) scheduleAgain.current()
      } catch (error) {
        if (isConflict(error)) await reloadAfterConflict()
        else setState('failed')
      }
    })
    queue.current = run.catch(() => undefined)
    return queue.current
  }, [playbookId, queryClient, readOnly, reloadAfterConflict, writeCache])

  const schedule = useCallback(() => {
    window.clearTimeout(timer.current)
    setState(current => current === 'saving' ? current : 'pending')
    timer.current = window.setTimeout(() => void flush(), PLAYBOOK_AUTOSAVE_DELAY_MS)
  }, [flush])
  scheduleAgain.current = schedule

  useEffect(() => () => window.clearTimeout(timer.current), [])
  // Leaving with an edit not yet saved asks first; a save in flight finishes on its own.
  useEffect(() => {
    if (state !== 'pending' && state !== 'saving') return
    const warn = (event: BeforeUnloadEvent) => { void flush(); event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [flush, state])

  /** Replaces one stage of the draft. Structural edits can be undone. */
  const updateStage = useCallback((next: PlaybookStage, options: { structural?: boolean } = {}) => {
    if (readOnly) return
    setStages(current => {
      if (!current) return current
      if (options.structural) {
        undo.current = [...undo.current.slice(-(UNDO_LIMIT - 1)), structuredClone(current)]
        setUndoDepth(undo.current.length)
      }
      return current.map(stage => stage.stage === next.stage ? next : stage)
    })
    schedule()
  }, [readOnly, schedule])

  const undoLast = useCallback(() => {
    const previous = undo.current.at(-1)
    if (!previous) return
    undo.current = undo.current.slice(0, -1)
    setUndoDepth(undo.current.length)
    setStages(previous)
    schedule()
  }, [schedule])

  /** Opens a module for editing; the open module saves on the same schedule as stages. */
  const openModule = useCallback((value: ScriptPlaybookModule | undefined) => {
    savedModule.current = value ? structuredClone(value) : undefined
    setModule(value ? structuredClone(value) : undefined)
  }, [])
  const updateModule = useCallback((value: ScriptPlaybookModule) => {
    if (readOnly) return
    setModule(value)
    schedule()
  }, [readOnly, schedule])

  /**
   * Runs a write that names the method's revision. The draft is flushed first, so
   * when another window saved in between there is nothing local to lose: the
   * method is reloaded quietly and the write is tried once more on its revision.
   */
  const withCurrentRevision = useCallback(async <T,>(write: () => Promise<T>): Promise<T> => {
    await flush()
    try {
      return await write()
    } catch (error) {
      if (!isConflict(error)) throw error
      await reload()
      setState('saved')
      return write()
    }
  }, [flush, reload])

  /** A new module is stored at once, so a step can name it in the same edit. */
  const createModule = useCallback(async (value: ScriptPlaybookModule) => {
    const response = await withCurrentRevision(() => screenwritingClient.playbooks.saveModule(playbookId, value, revision.current))
    if (response.revision) revision.current = response.revision
    writeCache(data => ({ ...data, revision: revision.current ?? data.revision,
      modules: [...data.modules.filter(item => item.key !== value.key), moduleSummaryOf(response.item)] }))
    return response.item
  }, [playbookId, withCurrentRevision, writeCache])

  const deleteModule = useCallback(async (key: string, locale: 'en' | 'zh-Hans') => {
    await flush()
    await screenwritingClient.playbooks.deleteModule(playbookId, locale, key)
    if (latest.current.module?.key === key) openModule(undefined)
    await queryClient.invalidateQueries({ queryKey: screenwritingKeys.workflow(playbookId) })
  }, [flush, openModule, playbookId, queryClient])

  const importBuiltinModules = useCallback(async (keys: string[]) => {
    await flush()
    const response = await screenwritingClient.playbooks.importBuiltinModules(playbookId, keys)
    revision.current = response.revision
    writeCache(data => ({ ...data, revision: response.revision,
      modules: [...data.modules.filter(item => !keys.includes(item.key)), ...response.items] }))
    await queryClient.invalidateQueries({ queryKey: screenwritingKeys.builtinModules(playbookId) })
    return response.items
  }, [flush, playbookId, queryClient, writeCache])

  const modules: ScriptPlaybookModuleSummary[] = useMemo(() => {
    const list = workflow.data?.modules ?? []
    // The open module's unsaved name and conditions already count everywhere it is shown.
    return module ? list.map(item => item.key === module.key ? moduleSummaryOf(module) : item) : list
  }, [module, workflow.data?.modules])
  const issues = useMemo(() => stages ? [...validateWorkflowStructure(stages), ...scriptWorkflowReadinessIssues(stages, modules)] : [], [modules, stages])

  const reloadOwn = useCallback(async () => { await reload(); setState('saved') }, [reload])
  const currentRevision = useCallback(() => revision.current, [])

  return {
    workflow, stages, modules, module, issues, state, undoDepth,
    updateStage, undo: undoLast, flush, openModule, updateModule, createModule, deleteModule, importBuiltinModules,
    /** Reloads the method after the arrangement dialog saved it; that is this window's own edit, not a conflict. */
    reload: reloadOwn,
    /** The revision the next save will name; read after a flush to hand it to another editor. */
    revision: currentRevision,
  }
}
