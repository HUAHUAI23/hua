import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SampleNote } from '../types.ts'

interface PanelRemote {
  list: () => Promise<{ ok: true; value: readonly SampleNote[] } | { ok: false; error: Error }>
}

type PanelProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'sampleNotes'> & InjectFace<PanelRemote>

/** Display notes through the Host service's Client Remote projection. */
export function NotesPanel({ t, list }: PanelProps): ReactNode {
  const [notes, setNotes] = useState<readonly SampleNote[]>([])
  const [failure, setFailure] = useState(false)
  const [loading, setLoading] = useState(true)
  const load = useCallback(async () => {
    setLoading(true)
    const result = await list()
    if (!result.ok) setFailure(true)
    else { setNotes(result.value); setFailure(false) }
    setLoading(false)
  }, [list])
  useEffect(() => { void load() }, [load])
  if (loading) return <div role="status">{t('panel.title')}</div>
  if (failure) return <div role="alert">{t('panel.error')} <button type="button" onClick={() => { void load() }}>{t('panel.retry')}</button></div>
  if (notes.length === 0) return <p>{t('panel.empty')}</p>
  return <ul aria-label={t('panel.title')}>
    {notes.map(note => <li key={note.id}><span>{note.text}</span></li>)}
  </ul>
}
