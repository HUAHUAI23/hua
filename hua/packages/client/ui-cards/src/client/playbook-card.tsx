/** 历史卡仅在明确点击后导航。DOC 打开的是回执版本。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DocumentId } from '@hua/documents'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PlaybookNavigateTarget } from '@hua/ui-playbooks/client'
import { useState } from 'react'
import type { DocumentCardActions } from './document-changed-card.tsx'
import type { PlaybookCardMeta } from './playbook.ts'
import css from './cards.module.css'

interface Props {
  readonly sessionId: SessionId
  readonly meta: PlaybookCardMeta
  readonly t: PropsLocale<'huaCards'>['t']
  readonly callId: string
  readonly actions: Pick<DocumentCardActions, 'openDocument'> & { openPlaybook(target: PlaybookNavigateTarget): void }
}

function navigationTarget({ canvasId, scope, scriptId, methodId, position, status }: PlaybookCardMeta): PlaybookNavigateTarget | undefined {
  if (!scope) return undefined
  const destination = { scope, ...(canvasId && { canvasId }) }
  if (scriptId) return {
    ...destination, scriptId: brandString<NonNullable<PlaybookNavigateTarget['scriptId']>>(scriptId),
    ...(position && { position }),
  }
  if (methodId) return { ...destination, methodId: brandString<NonNullable<PlaybookNavigateTarget['methodId']>>(methodId) }
  return { ...destination, view: status === 'methods' ? 'methods' : 'scripts' }
}

/** @param props - 当次工作台摘要和导航入口。
 * @returns 不订阅当前稿的历史卡片。
 */
export function PlaybookCard({ meta, t, callId, actions, sessionId }: Props) {
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)
  const { position, document, methodId, scriptId, estimate, usage } = meta
  const target = navigationTarget(meta)
  const version = (n: number | null) => n === null ? t('plyMissing') : t('documentVersion', { version: String(n) })
  const references = [
    [t('plyScript'), scriptId], [t('plyMethod'), methodId], [t('plyRun'), meta.runId],
    [t('composeJob'), meta.jobId], [t('plyChain'), meta.chainRunId], [t('plyCheckpoint'), meta.checkpointId],
  ] as const
  const open = async () => {
    if (!document) return
    setOpening(true)
    setFailed(false)
    try {
      setFailed(!await actions.openDocument(brandString<DocumentId>(document.documentId), document.version, {
        ...(scriptId && { scriptId }), ...(meta.canvasId && { canvasId: meta.canvasId }), ...(sessionId && { sessionId }),
      }))
    } catch {
      setFailed(true)
    } finally {
      setOpening(false)
    }
  }
  return (
    <section className={css.card} data-card-kind="playbook" data-call-id={callId} data-status={meta.status}>
      <header>
        <strong>{t('plyTitle')} · {t(`ply_${meta.status}`)}</strong>
        <small title={callId}>{t('agent')}</small>
      </header>
      {position && <p>
        {position.episode === null ? t('plySeries') : t('plyEpisode', { number: String(position.episode) })}
        {' · '}{position.stageId} / {position.stepId}
        {meta.revision && <> · {t('plyRevision', { number: String(meta.revision) })}</>}
      </p>}
      {meta.items?.map((item, index) => (
        <small key={index}>
          {item.episode && t('plyEpisode', { number: String(item.episode) }) + ' · '}
          {item.stage && item.stage + ' · '}{item.name ?? item.title}
          {item.revision && ' · ' + t('plyRevision', { number: String(item.revision) })}
          {item.document && version(item.document.version) + ' · ' + item.document.documentId}
          {item.version && item.currentVersion !== undefined && version(item.version) + ' → ' + version(item.currentVersion)}
        </small>
      ))}
      {estimate && <small>{t('estimateLabel', { amount: `${estimate.amount} ${estimate.currency}` })}</small>}
      {usage && <small>{t('plyUsed', { amount: `${usage.amount} ${usage.currency}` })}</small>}
      {meta.changes?.map(c => <p key={c.documentId}>{version(c.version)} → {version(c.currentVersion)} · {c.documentId}</p>)}
      {meta.waiting?.map(p => <small key={JSON.stringify(p)}>{t('plyWaiting')} · {p.stageId} / {p.stepId} {p.episode}</small>)}
      {meta.errorCode && <p>{meta.errorCode} {meta.causeCode}</p>}
      {document && <p>{version(document.version)} · {document.documentId}</p>}
      {(scriptId || methodId) && <details>
        <summary>{t('plyDetails')}</summary>
        {references.map(([label, id]) =>
          id && <small key={label}>{label} · <code className={css.mediaId}>{id}</code></small>)}
      </details>}
      <footer className={css.playbookActions}>
        {document && <button type="button" disabled={opening} onClick={() => { void open() }}>{t(opening ? 'locating' : 'openInEditor')}</button>}
        {target && <button type="button" onClick={() => { actions.openPlaybook(target) }}>{t('plyOpen')}</button>}
      </footer>
      {failed && <p role="status">{t('documentUnavailable')}</p>}
    </section>
  )
}
