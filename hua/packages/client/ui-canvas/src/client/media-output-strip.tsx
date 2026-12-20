/** Batch outputs for the currently displayed generation task. */
import { useState } from 'react'
import type { NodeMediaView } from '@hua/contracts'
import type { CanvasNodeUiProps } from './node-registry.ts'
import css from './surface.module.css'

/** Switch the effective output through the same Host action as the version gallery. */
export function MediaOutputStrip({ id, mediaView, video, flows, t, urlFor }: Pick<CanvasNodeUiProps, 'id' | 'flows' | 't' | 'urlFor'> & {
  mediaView: NodeMediaView
  video: boolean
}) {
  const [state, setState] = useState<'idle' | 'pending' | 'failed'>('idle')
  const { versions, selected } = mediaView
  const version = selected ? versions.find(item => item.taskId === selected.taskId) : versions.at(-1)
  const selectOutput = flows?.selectOutput
  if (!version || version.mediaIds.length < 2 || !selectOutput) return null
  const { taskId } = version
  async function select(index: number) {
    setState('pending')
    try {
      await selectOutput?.({ nodeId: id, selected: { taskId, index } })
      setState('idle')
    } catch {
      setState('failed')
    }
  }
  return <div className={`nodrag nopan nowheel ${css.outputStrip}`}>
    {version.mediaIds.map((mediaId, index) => (
      <button key={index} type="button" disabled={state === 'pending'}
        aria-pressed={index === (selected?.index ?? 0)} aria-label={`${t('selectVersion')} ${index + 1}`}
        onClick={event => { event.stopPropagation(); void select(index) }}>
        <img src={urlFor(mediaId, video ? 'poster' : 'thumb')} alt="" loading="lazy" draggable={false} />
      </button>
    ))}
    {state === 'failed' && <span role="alert">{t('versionSelectFailed')}</span>}
  </div>
}
