/** The same read-only generation request in the conversation and selected canvas node. */
import { useState } from 'react'
import type { SubmittedGeneration } from '../index.ts'
import { AudioPlayer } from './AudioPlayer.tsx'
import type { generationEn, KitLocaleKey } from './copy.ts'
import css from './submission.module.css'

interface Props {
  value: SubmittedGeneration
  modelName: string
  t: (key: keyof typeof generationEn | KitLocaleKey) => string
  collapsed?: boolean
}

/**
 * @param props - Host snapshot for one attempt. The model name is resolved by the submitted model key.
 * @returns Selectable request details with a copy action that never submits the form.
 */
export function Submission({ value, modelName, t, collapsed }: Props) {
  const [expanded, setExpanded] = useState(!collapsed)
  const [feedback, setFeedback] = useState<'requestCopied' | 'requestCopyFailed'>()
  const { durationSeconds, references, prompt } = value
  const duration = durationSeconds === -1 ? t('requestAuto') : durationSeconds && `${durationSeconds} ${t('requestSeconds')}`
  const title = t(value.planned ? 'requestPlanned' : 'requestTitle')
  const settings = [modelName || t('requestNoModel'), value.resolution, value.ratio, duration,
    value.serviceName && `${t('requestService')} ${value.cloudService ? t('requestCloud') : value.serviceName}`].filter(Boolean).join(' · ')
  const media = references.map(({ kind, role, url }, index) => {
    const label = role === 'first_frame' ? 'requestFirst' : role === 'last_frame' ? 'requestLast'
      : kind === 'image' ? 'requestImage' : kind === 'audio' ? 'requestAudio' : 'requestVideo'
    return { label: `${index + 1}. ${t(label)}`, url, kind }
  })
  async function copy() {
    try {
      await navigator.clipboard.writeText([prompt, settings, ...media.map(item => item.label + ' ' + (item.url ?? t('requestPending')))].join('\n'))
      setFeedback('requestCopied')
    } catch {
      setFeedback('requestCopyFailed')
    }
  }
  const body = <section className={css.request} data-submission="">
    <header>
      <strong>{settings}</strong>
      <button type="button" onClick={() => { void copy() }}>{t('requestCopy')}</button>
    </header>
    {feedback && <small role="status">{t(feedback)}</small>}
    <p>{prompt || t('requestEmpty')}</p>
    {!!media.length && <ul aria-label={t('requestMedia')}>
      {media.map(({ url, label, kind }) => <li key={label}>
        {!url ? <span>{label} · {t('requestPending')}</span> : kind === 'audio'
          ? expanded && <AudioPlayer title={label} src={url} t={t} />
          : <><img alt="" loading="lazy" src={url + '?v=thumb'} /><span>{label}</span></>}
      </li>)}
    </ul>}
  </section>
  return collapsed ? <details className={css.details} onToggle={event => { setExpanded(event.currentTarget.open) }}>
    <summary>{title}</summary>{body}
  </details> : <section className={css.details}>
    <strong>{title}</strong>{body}
  </section>
}
