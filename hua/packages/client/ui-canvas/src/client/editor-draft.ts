/** Unresolved edits belong to the canvas even while a card or its composer is unmounted. */
import { createContext, useCallback, useContext, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import type { NodeId } from '@hua/ids'
import type { useAssetNames } from './asset-names.ts'
import type { ConflictDraft, PendingNodeEditStore } from './pending-edits.ts'

/** The same store observes mirror updates and gates generation. */
export const CanvasEdits = createContext<PendingNodeEditStore | undefined>(undefined)

type Names = ReturnType<typeof useAssetNames>

/**
 * @param id Node whose draft may outlive the editor.
 * @returns The unresolved draft, if any.
 */
function useConflict(id: NodeId): ConflictDraft | undefined {
  const edits = useContext(CanvasEdits)
  return useSyncExternalStore(
    useCallback(listener => edits?.subscribe(id, listener) ?? (() => {}), [edits, id]),
    () => edits?.conflict(id),
  )
}

/**
 * @param id Node being edited.
 * @param source Latest value including the local echo until the queue detects a conflict.
 * @param active Whether changes from outside must be presented for a choice.
 * @param names Prompt reference conversion, omitted for plain text.
 * @returns Display text and editing actions shared by the inline and expanded fields.
 */
export function useEditorDraft(id: NodeId, source: string, active: boolean, names?: Names) {
  const edits = useContext(CanvasEdits)
  const shared = useConflict(id)
  const [local, setLocal] = useState<{ id: NodeId; draft: ConflictDraft }>()
  const [edit, setEdit] = useState<{ id: NodeId; names: Names | undefined; before: string; stored: string; shown: string }>()
  const display = (stored: string) => names ? names.display(stored) : stored
  const current = edit?.id === id ? edit : undefined
  const changed = current && current.before !== source && current.stored !== source
  const pending = shared ?? (local?.id === id ? local.draft : undefined)
  const conflict = pending ?? (active && changed ? current : undefined)
  // Remember typed prefixes verbatim, including ambiguous references not encoded yet.
  const shown = conflict
    ? conflict.shown ?? (conflict.stored === current?.stored ? current.shown : display(conflict.stored))
    : current?.shown ?? display(source)
  const setConflict = useCallback((draft: ConflictDraft | undefined) => {
    if (edits) edits.setConflict(id, draft)
    else setLocal(draft && { id, draft })
  }, [edits, id])

  useLayoutEffect(() => {
    if (conflict && !pending) setConflict({ stored: conflict.stored, shown })
    else if (pending && pending.shown === undefined && pending.stored === current?.stored) {
      setConflict({ stored: pending.stored, shown })
    }
  }, [conflict, current, pending, setConflict, shown])

  if (!conflict && edit) {
    if (!current || changed || (!active && current.names !== names)) setEdit(undefined)
    else if (current.before !== source) setEdit({ ...current, before: source })
  }

  function begin() {
    if (!current && !conflict) setEdit({ id, names, before: source, stored: source, shown: display(source) })
  }
  const change = useCallback((value: string) => {
    const stored = names ? names.encode(value).text : value
    if (conflict) {
      setConflict({ stored, shown: value })
      return undefined
    }
    setEdit({ id, names, before: source, stored, shown: value })
    return stored
  }, [names, conflict, setConflict, id, source])
  function resolve(keep: boolean) {
    const stored = keep && conflict ? conflict.stored : source
    setConflict(undefined)
    setEdit({ id, names, before: source, stored, shown: keep ? shown : display(source) })
    return stored
  }
  return { shown, conflict, change, begin, resolve }
}
