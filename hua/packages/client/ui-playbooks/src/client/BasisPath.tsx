/** Focused checkpoint inputs and transitive differences supplied by the Host. */
import type { BasisRef, DocumentContent } from '@hua/documents/types'
import type { Position, ScriptView } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

/**
 * @param view - Method snapshot containing the position.
 * @param position - Script position, or the source document.
 * @param t - Workbench translator.
 * @returns Human-readable location including episode and step.
 */
export function locationLabel(view: ScriptView, position: Position | null, t: TranslateFn) {
  if (!position) return t('basisSource')
  const stage = view.method.stages.find(item => item.id === position.stageId)
  const step = stage?.steps.find(item => item.id === position.stepId)
  return [
    stage?.title ?? position.stageId,
    position.episode === null ? t('detailSeriesEpisode') : formatMessage(t('episodeNumberLabel'), { episode: position.episode }),
    step?.title ?? position.stepId,
  ].join(' / ')
}

/**
 * @param props - Focused view and navigation to its upstream positions or source.
 * @returns Exact recorded versions and the first changed input in method order.
 */
export function BasisPath({ view, pending, navigate, openMaterial, t }: {
  pending: { current: DocumentContent } | undefined
  view: ScriptView
  openMaterial: (id: BasisRef['documentId'], version?: number) => void
  navigate: (position: Position | null, version?: number) => void
  t: TranslateFn
}) {
  const stages = view.method.stages
  const stageIndex = (p: Position) => stages.findIndex(stage => stage.id === p.stageId)
  const stepIndex = (p: Position) => stages[stageIndex(p)]?.steps.findIndex(step => step.id === p.stepId) ?? -1
  const saved = view.checkpoints.at(-1)
  const location = (id: string) => {
    const input = saved?.inputs.find(item => item.documentId === id)
    return { position: input?.position ?? null, deletedEpisode: Boolean(input && 'deletedEpisode' in input) }
  }
  const label = (id: string, position: Position | null) =>
    !position && id !== view.source.documentId
      ? view.supplements?.find(item => item.documentId === id)?.title ?? t('supplementRemoved')
      : locationLabel(view, position, t)
  function open(id: BasisRef['documentId'], position: Position | null, version?: number) {
    if (!position) openMaterial(id, version)
    else navigate(position, version)
  }
  const direct = pending?.current.basisRefs.flatMap(input => {
    const ref = view.references?.find(item => item.documentId === input.documentId)
    if (!ref || ref.version === input.version) return []
    return [{ ...input, position: ref.position, currentVersion: ref.version, deletedEpisode: false }]
  }) ?? []
  const changes = [...direct, ...view.changes.filter(change => !direct.some(input =>
    input.documentId === change.documentId && input.version === change.version))].sort(({ position: a }, { position: b }) => {
    if (!a || !b) return Number(Boolean(a)) - Number(Boolean(b))
    return stageIndex(a) - stageIndex(b) || (a.episode ?? 0) - (b.episode ?? 0) || stepIndex(a) - stepIndex(b)
  })
  return <>
    {changes.length > 0 && <>
      <p className={styles.warningBanner} role="status">
        {formatMessage(t('detailStaleWarning'), { count: changes.length })}
      </p>
      {changes.map((change, index) => (
        <button type="button" key={JSON.stringify([change.documentId, change.version, change.position])}
          className={styles.detailStepButton} disabled={change.deletedEpisode || change.currentVersion === null} onClick={() => { open(change.documentId, change.position, change.currentVersion ?? undefined) }}>
          {index === 0 && <strong>{t('firstChanged')} · </strong>}
          {change.deletedEpisode ? t('basisDeletedEpisode') : label(change.documentId, change.position)} · v{change.version} → {change.currentVersion === null ? t('unavailable') : `v${change.currentVersion}`}
        </button>
      ))}
    </>}
    {view.waiting.length > 0 && <>
      <p className={styles.detailBasisItem}>{formatMessage(t('detailWaitingWarning'), { count: view.waiting.length })}</p>
      {view.waiting.map(position => (
        <button type="button" key={JSON.stringify(position)} className={styles.detailStepButton} onClick={() => { navigate(position) }}>
          {locationLabel(view, position, t)}
        </button>
      ))}
    </>}
    <button type="button" className={styles.detailStepButton} onClick={() => { openMaterial(view.source.documentId, view.source.version) }}>
      {formatMessage(t('detailSourceRef'), { version: view.source.version })}
    </button>
    {pending && pending.current.version !== saved?.version && <>
      <strong>{formatMessage(t('pendingBasis'), { version: pending.current.version })}</strong>
      {pending.current.basisRefs.map(basisButton)}
    </>}
    {saved && saved.inputs.length > 0 && <>
      <strong>{formatMessage(t('savedBasis'), { version: saved.version })}</strong>
      {saved.inputs.map(basisButton)}
    </>}
  </>

  function basisButton({ documentId, version }: BasisRef) {
    const { position, deletedEpisode } = location(documentId)
    return (
      <button type="button" key={documentId} className={styles.detailStepButton} disabled={deletedEpisode}
        onClick={() => { openMaterial(documentId, version) }}>
        {deletedEpisode ? t('basisDeletedEpisode') : label(documentId, position)} · v{version}
      </button>
    )
  }
}
