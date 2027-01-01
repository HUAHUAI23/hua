import { isWritingSession } from '@hua/documents/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DocumentId, DocumentKind } from '@hua/documents'
import { useEffect, useRef, useState } from 'react'
import type { CardDocumentSnapshot, DocumentNavigateTarget } from '../types.ts'
import type { CanvasCardsLocaleKey } from './locales.ts'
import type { DocumentChangedPresentation } from './router.ts'
import css from './cards.module.css'

/** Document-card actions injected by the client plugin. */
export interface DocumentCardActions {
  getDocument(documentId: DocumentId): Promise<CardDocumentSnapshot | null>
  openDocument(documentId: DocumentId, version?: number, owner?: Pick<DocumentNavigateTarget, 'sessionId' | 'scriptId' | 'canvasId'>): Promise<boolean>
  onReset(refresh: () => void): () => void
}

interface DocumentChangedCardProps {
  readonly sessionId?: SessionId
  readonly meta: DocumentChangedPresentation
  readonly initialTitle?: string | undefined
  readonly initialKind?: DocumentKind | undefined
  readonly previousVersion?: number | undefined
  readonly callId: string
  readonly t: PropsLocale<'huaCards'>['t']
  readonly actions: DocumentCardActions
}

const DOCUMENT_KIND_KEYS: Readonly<Record<DocumentKind, CanvasCardsLocaleKey>> = {
  script: 'documentScript',
  storyboard: 'documentStoryboard',
  text: 'documentText',
}

/**
 * Render a document change card for hua.document.changed.v1 with version summary and editor open action.
 * @param props - validated presentation metadata, fallback call arguments, call ID, locale helper, and Host actions.
 * @returns Versioned document card element.
 */
export function DocumentChangedCard({
  meta,
  sessionId,
  initialTitle,
  initialKind,
  previousVersion,
  callId,
  t,
  actions,
}: DocumentChangedCardProps) {
  const [snapshot, setSnapshot] = useState<CardDocumentSnapshot | null | undefined>(undefined)
  const [unavailable, setUnavailable] = useState(false)
  const [opening, setOpening] = useState(false)
  const generation = useRef(0)

  useEffect(() => {
    let active = true
    const refresh = () => {
      const current = ++generation.current
      void actions.getDocument(meta.documentId).then(result => {
        if (!active || generation.current !== current) return
        setSnapshot(result)
        setUnavailable(result === null)
      }).catch(() => {
        // Keep recorded metadata visible when Host lookup is temporarily offline.
      })
    }
    const unsubscribe = actions.onReset(refresh)
    refresh()
    return () => {
      active = false
      generation.current++
      unsubscribe()
    }
  }, [actions, meta.documentId])

  const open = async (id = meta.documentId, version = meta.documentVersion) => {
    setOpening(true)
    setUnavailable(false)
    try {
      const ok = await actions.openDocument(id, version, sessionId ? { sessionId } : undefined)
      setUnavailable(!ok)
    } catch {
      setUnavailable(true)
    } finally {
      setOpening(false)
    }
  }

  const writing = sessionId && isWritingSession(sessionId)
  const created = writing ? 'writingCreated' : 'documentCreated'
  const saved = writing ? 'writingSaved' : 'documentSaved'
  const displayTitle = snapshot?.title ?? meta.title ?? initialTitle ?? t(writing ? 'writingUntitled' : 'untitledDocument')
  const displayKind = snapshot?.kind ?? meta.kind ?? initialKind
  const versionLabel = meta.action === 'saved'
    && previousVersion !== undefined
    && Number.isSafeInteger(previousVersion)
    && previousVersion >= 1
    && previousVersion < meta.documentVersion
    ? t('documentVersionChange')
      .replace('{from}', String(previousVersion))
      .replace('{to}', String(meta.documentVersion))
    : t('documentVersion').replace('{version}', String(meta.documentVersion))
  const basisLabel = meta.basisRefs.length === 1
    ? t('documentBasisOne')
    : meta.basisRefs.length > 1
      ? t('documentBasisCount').replace('{count}', String(meta.basisRefs.length))
      : undefined

  return (
    <section
      className={css.card}
      data-call-id={callId}
      data-card-kind="document-changed"
      data-document-id={meta.documentId}
    >
      <header>
        <strong>{t(meta.action === 'created' ? created : saved)}</strong>
        <small title={callId}>{t('agent')}</small>
      </header>
      <div className={css.entityRow}>
        <div className={css.entitySummary}>
          <div className={css.entityInfo}>
            <span className={css.entityTitle}>{displayTitle}</span>
            <span className={css.entityMeta}>
              {displayKind && <span>{t(DOCUMENT_KIND_KEYS[displayKind])}</span>}
              <code className={css.refBadge}>{versionLabel}</code>
              {basisLabel && <span>{basisLabel}</span>}
            </span>
          </div>
        </div>
        <button type="button" disabled={opening} onClick={() => { void open() }}>
          {t(opening ? 'locating' : 'openInEditor')}
        </button>
      </div>
      {basisLabel && <details>
        <summary>{t('inspectBasis')}</summary>
        <div className={css.playbookActions}>
          {meta.basisRefs.map(({ documentId, version }) => <button type="button" key={documentId + ':' + String(version)}
            disabled={opening} onClick={() => { void open(documentId, version) }}>
            {documentId} · {t('documentVersion', { version: String(version) })}
          </button>)}
        </div>
      </details>}
      {unavailable && <p role="status">{t(writing ? 'writingUnavailable' : 'documentUnavailable')}</p>}
    </section>
  )
}
