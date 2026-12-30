import { followPicture } from './audio-gesture'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { mergeEdit, type Edit, type EditConflict, type EditVersion } from '@mina/contracts/modules/production/edit-protocol'
import { editingClient, editingKeys } from '../api/editing-client'
import { resolveField } from './timeline'
import { EditHistory, sameEdit as same } from './edit-history'
import { parseEditRecovery } from './edit-recovery'

const empty: Edit = { mode: 'storyboard', clips: [] }
export interface EditCollision { current: EditVersion; incoming: Edit; merged: Edit; conflicts: EditConflict[] }

export function useTakes(sessionId: string, shotId?: string, enabled = true) {
  return useInfiniteQuery({ queryKey: editingKeys.takes(sessionId, shotId), enabled, retry: false, initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => editingClient.takes(sessionId, { ...(shotId ? { shotId } : {}), ...(pageParam ? { cursor: pageParam } : {}) }, signal),
    getNextPageParam: page => page.nextCursor,
    // Only the open bin polls while its visible materials lack proxies. Hidden panels do no work.
    refetchInterval: query => query.state.data?.pages.some(page => page.items.some(take => !take.missing && (!take.proxyMediaObjectId || !take.spriteMediaObjectId))) ? 15_000 : false,
    refetchIntervalInBackground: false,
  })
}

/** Local history and a serialized optimistic writer. Edits made during a save are rebased, never replaced. */
export function useEditDocument(sessionId: string, initialDraft?: Edit) {
  const client = useQueryClient()
  const query = useQuery({ queryKey: editingKeys.edit(sessionId), retry: false, queryFn: ({ signal }) => editingClient.get(sessionId, signal) })
  const [draft, setDraft] = useState<Edit | null>(null), [current, setCurrent] = useState<EditVersion | null>(null)
  const [status, setStatus] = useState<'loading' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict'>('loading')
  const [error, setError] = useState<unknown>(), [collision, setCollision] = useState<EditCollision>()
  const [historyIndex, setHistoryIndex] = useState(0), [historyLength, setHistoryLength] = useState(1), [gesturing, setGesturing] = useState(false)
  const history = useRef<EditHistory | null>(null), initialized = useRef(false), seedPending = useRef(false), saving = useRef<Promise<boolean> | null>(null)
  const state = useRef({ draft: null as Edit | null, base: null as EditVersion | null, conflict: false })
  const recoveryKey = `mina.edit.draft.${sessionId}`
  const clearRecovery = useCallback(() => { try { sessionStorage.removeItem(recoveryKey) } catch { /* Private browsing. */ } }, [recoveryKey])
  const persistRecovery = useCallback((edit = history.current?.present ?? state.current.draft) => {
    if (!edit) return
    const base = state.current.base
    const recovery = { edit, baseVersion: base?.version ?? 0, baseHash: base?.hash ?? '', baseEdit: base?.edit ?? empty }
    try { sessionStorage.setItem(recoveryKey, JSON.stringify(recovery)) } catch { /* Private browsing or quota. */ }
  }, [recoveryKey])
  const install = useCallback((edit: Edit, base: EditVersion | null, conflict = false) => {
    state.current = { draft: edit, base, conflict }
    history.current = new EditHistory(edit)
    setHistoryIndex(0); setHistoryLength(1); setDraft(edit); setCurrent(base)
    setError(undefined)
    const clean = same(edit, base?.edit ?? empty)
    setStatus(conflict ? 'conflict' : clean ? 'saved' : 'dirty')
    if (clean) clearRecovery()
  }, [clearRecovery])

  useEffect(() => {
    if (!query.data) return
    const remote = query.data.current
    if (!initialized.current) {
      initialized.current = true
      const recovered = parseEditRecovery(typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(recoveryKey))
      if (recovered) {
        const sameBase = recovered.baseVersion === (remote?.version ?? 0) && recovered.baseHash === (remote?.hash ?? '')
        if (sameBase) install(recovered.edit, remote)
        else if (remote) {
          const merged = mergeEdit(recovered.baseEdit, remote.edit, recovered.edit, 'person')
          install(merged.edit, remote, merged.conflicts.length > 0)
          if (merged.conflicts.length) setCollision({ current: remote, incoming: recovered.edit, merged: merged.edit, conflicts: merged.conflicts })
        } else install(recovered.edit, null)
      } else if (remote) install(remote.edit, remote)
      else if (initialDraft) install(initialDraft, null)
      else { install(empty, null); seedPending.current = true }
    } else if (remote?.version !== state.current.base?.version && !history.current?.active && !state.current.conflict && same(state.current.draft, state.current.base?.edit ?? empty)) {
      install(remote?.edit ?? initialDraft ?? empty, remote)
    } else if (seedPending.current && initialDraft && !state.current.conflict && same(state.current.draft, empty)) {
      // The edit endpoint can respond before takes provide the storyboard seed.
      // Adopt it only while the person has not changed the empty draft.
      seedPending.current = false
      install(initialDraft, remote)
    }
  }, [query.data, initialDraft, install, recoveryKey])

  useEffect(() => {
    if (!query.isError || initialized.current) return
    setError(query.error)
    setStatus('error')
  }, [query.error, query.isError])

  const publish = useCallback(() => {
    const local = history.current
    if (!local) return
    state.current.draft = local.present; setDraft(local.present)
    setHistoryIndex(local.index); setHistoryLength(local.entries.length)
    const clean = same(local.present, state.current.base?.edit ?? empty)
    setStatus(clean ? 'saved' : 'dirty')
    if (clean) clearRecovery()
    setError(undefined)
  }, [clearRecovery])
  const change = useCallback((next: Edit | ((edit: Edit) => Edit), record = true) => {
    const before = state.current.draft
    if (!before || state.current.conflict) return
    const edit = typeof next === 'function' ? next(before) : next
    if (history.current?.change(followPicture(before,edit), record)) { seedPending.current = false; publish() }
  }, [publish])

  const begin = useCallback(() => { if (!state.current.conflict) { history.current?.begin(); setGesturing(true) } }, [])
  const checkpoint = useCallback(() => {
    history.current?.commit(); setGesturing(false); publish()
  }, [publish])
  const cancel = useCallback(() => { history.current?.cancel(); setGesturing(false); publish() }, [publish])
  const travel = useCallback((delta: number) => {
    if (!state.current.conflict && history.current?.travel(delta)) { setGesturing(false); publish() }
  }, [publish])
  const undo = useCallback(() => travel(-1), [travel]), redo = useCallback(() => travel(1), [travel])

  const flush = useCallback(async (): Promise<boolean> => {
    if (saving.current) { const ok = await saving.current; return ok ? flush() : false }
    const snapshot = state.current
    if (!snapshot.draft || snapshot.conflict || history.current?.active) return false
    if (snapshot.base && same(snapshot.draft, snapshot.base.edit)) return true
    const submitted = snapshot.draft, base = snapshot.base
    setStatus('saving')
    const task = (async () => {
      try {
        const result = await editingClient.save(sessionId, { baseVersion: base?.version ?? 0, edit: submitted })
        if ('conflict' in result) {
          const local = state.current.draft ?? submitted
          const merged = mergeEdit(base?.edit ?? empty, result.current.edit, local, 'person')
          state.current.conflict = true
          const conflicts = merged.conflicts.length ? merged.conflicts : result.conflicts.map(conflict => ({
            clipId: conflict.clipId, field: conflict.field, base: conflict.base, current: conflict.current, incoming: conflict.incoming,
          }))
          setCollision({ current: result.current, incoming: local, merged: merged.edit, conflicts })
          setStatus('conflict'); return false
        }
        const remote = result.current
        const after = state.current.draft ?? submitted
        const merged = mergeEdit(submitted, remote.edit, after, 'person')
        if (merged.conflicts.length) {
          state.current.conflict = true
          setCollision({ current: remote, incoming: after, merged: merged.edit, conflicts: merged.conflicts })
          setStatus('conflict'); return false
        }
        history.current?.rebase(submitted, remote.edit)
        state.current.base = remote; setCurrent(remote)
        const next = history.current?.present ?? merged.edit
        state.current.draft = next; setDraft(next)
        if (same(remote.edit, next)) { setStatus('saved'); clearRecovery() }
        else setStatus('dirty')
        client.setQueryData(editingKeys.edit(sessionId), { current: remote })
        void client.invalidateQueries({ queryKey: editingKeys.history(sessionId) })
        void client.invalidateQueries({ queryKey: ['agents', 'session', sessionId] })
        return true
      } catch (cause) { setError(cause); setStatus('error'); return false }
    })()
    saving.current = task
    try { return await task } finally { saving.current = null }
  }, [sessionId, client, clearRecovery])

  useEffect(() => {
    if (status !== 'dirty' || gesturing) return
    const timer = setTimeout(() => void flush(), 2000)
    return () => clearTimeout(timer)
  }, [draft, status, gesturing, flush])
  useEffect(() => {
    if (!draft || gesturing || status === 'saved' || status === 'loading') return
    const timer = setTimeout(() => {
      persistRecovery()
    }, 300)
    return () => clearTimeout(timer)
  }, [draft, gesturing, persistRecovery, status])
  const flushRef = useRef(flush); flushRef.current = flush
  useEffect(() => () => {
    history.current?.commit()
    if (history.current) state.current.draft = history.current.present
    if (state.current.draft && !same(state.current.draft, state.current.base?.edit ?? empty)) persistRecovery()
    void flushRef.current()
  }, [persistRecovery])
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      history.current?.commit()
      if (history.current) state.current.draft = history.current.present
      if (!same(state.current.draft, state.current.base?.edit ?? empty)) {
        persistRecovery()
        event.preventDefault()
        void flushRef.current()
      }
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [persistRecovery])

  const resolve = (choices: boolean[]) => {
    if (!collision) return
    const edit = collision.conflicts.reduce((next, conflict, i) => resolveField(next, conflict, choices[i] ?? false), collision.merged)
    install(edit, collision.current); setCollision(undefined)
  }
  const finalize = async (gateId?: string) => {
    if (status !== 'saved' || !state.current.base || !same(state.current.draft, state.current.base.edit)) return false
    try {
      const result = await editingClient.finalize(sessionId, state.current.base.version, state.current.base.hash, gateId)
      if (!result.current) return false
      state.current.base = result.current; setCurrent(result.current)
      // Finalization changes metadata, not local edit history. A person may
      // also have edited again while the finalize request was in flight.
      setStatus(same(state.current.draft, result.current.edit) ? 'saved' : 'dirty')
      client.setQueryData(editingKeys.edit(sessionId), result)
      void client.invalidateQueries({ queryKey: ['agents', 'session', sessionId] })
      return true
    } catch (cause) { setError(cause); setStatus('error'); return false }
  }
  return { draft, current, status, error: error ?? query.error, collision, resolve, change, begin, cancel, checkpoint, flush, finalize,
    retry: query.refetch, retrying: query.isFetching,
    undo, redo, canUndo: historyIndex > 0, canRedo: historyIndex < historyLength - 1 }
}
