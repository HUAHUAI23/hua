import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { SampleNote } from '../types.ts'

interface PanelRemote {
  list: () => Promise<RemoteResult<readonly SampleNote[]>>
}

type PanelProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'sampleNotes'> & InjectFace<PanelRemote>

/** Display notes through the Host service's Client Remote projection. */
export function NotesPanel({ t, list }: PanelProps): ReactNode {
  const [notes, setNotes] = useState<readonly SampleNote[]>([])
  const [failure, setFailure] = useState(false)
  const [loading, setLoading] = useState(true)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const result = await list()
      if (result.ok) {
        setNotes(result.value)
        setFailure(false)
      } else {
        setFailure(true)
      }
    } catch {
      setFailure(true)
    } finally {
      setLoading(false)
    }
  }, [list])
  useEffect(() => { void load() }, [load])
  if (loading && notes.length === 0) return <div role="status">{t('panel.title')}</div>
  return <>
    {failure && <div role="alert">{t('panel.error')} <button type="button" onClick={() => { void load() }}>{t('panel.retry')}</button></div>}
    {notes.length === 0
      ? !failure && <p>{t('panel.empty')}</p>
      : <ul aria-label={t('panel.title')}>
        {notes.map(note => <li key={note.id}><span>{note.text}</span></li>)}
      </ul>}
  </>
}
