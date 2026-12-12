import { useEffect, useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useBlocker } from '@tanstack/react-router'
import type { FreeChatPack, FreeChatPreset } from '@mina/contracts/modules/free-chat'

import { PresetAutosave } from '../domain/preset-autosave'
import { freeChatClient } from './free-chat-client'
import { freeChatKeys } from './free-chat-keys'

/** The editor keeps its local draft; successful writes update detail and summary caches directly. */
export function usePresetAutosave(initial: FreeChatPreset) {
  const client = useQueryClient()
  const [autosave] = useState(() => new PresetAutosave(initial, async value => {
    const saved = await freeChatClient.presets.update(initial.id, { ...value, name: value.name.trim() })
    client.setQueryData(freeChatKeys.preset(initial.id), saved)
    client.setQueryData<FreeChatPack[]>(freeChatKeys.packs(), current => current?.map(pack => ({ ...pack,
      presets: pack.presets.map(preset => preset.id === saved.id ? { ...preset, name: saved.name, summary: saved.summary, revision: saved.revision, updatedAt: saved.updatedAt } : preset),
    })))
  }))
  const snapshot = useSyncExternalStore(autosave.subscribe, autosave.getSnapshot)
  useBlocker({
    shouldBlockFn: async () => !(await autosave.flush()),
    // The lifecycle handler below also tries to flush before showing the browser's warning.
    enableBeforeUnload: false,
  })

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (autosave.getSnapshot().dirty || autosave.getSnapshot().status === 'saving') { void autosave.flush(); event.preventDefault(); event.returnValue = '' }
    }
    const visibility = () => { if (document.visibilityState === 'hidden') void autosave.flush() }
    const keyboard = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void autosave.flush() }
    }
    window.addEventListener('beforeunload', beforeUnload)
    window.addEventListener('keydown', keyboard)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      window.removeEventListener('keydown', keyboard)
      document.removeEventListener('visibilitychange', visibility)
      autosave.cancelTimer()
      if (autosave.getSnapshot().dirty) void autosave.flush()
    }
  }, [autosave])

  return { ...snapshot, edit: autosave.edit, flush: autosave.flush }
}
