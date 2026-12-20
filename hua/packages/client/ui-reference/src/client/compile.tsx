/** 报价只绑定一份已存分镜的选镜和模型，用户另行确认后才能运行。 */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { isPlanItemBlocked, ModelKeySchema, type InsertPlanResult, type ShotId } from '@hua/contracts'
import { uuidv7 } from '@hua/ids'
import type { EditorDraft } from '@hua/reference-video-local/types'
import { useEffect, useRef, useState } from 'react'
import type { CompileRequest, Connection } from './actions.ts'
import css from './card.module.css'

type Props = Pick<PropsLocale<'huaReference'>, 't'> & { api: Connection; base: EditorDraft; disabled: boolean }
type Quote = { input: CompileRequest; amount: number; currency: string }

export function Compile({ api, base, t, disabled }: Props) {
  const [selected, select] = useState<ShotId[]>([])
  const [video, setVideo] = useState('')
  const [image, setImage] = useState('')
  const [offer, quote] = useState<Quote>()
  const [outcome, finish] = useState<Awaited<ReturnType<Connection['compile']>>>()
  const [receipt, applied] = useState<InsertPlanResult>()
  const [insertError, warn] = useState<'stalePlan' | 'pendingReceipt' | 'insertError'>()
  const [busy, pending] = useState(false)
  const [error, fail] = useState(false)
  const watcher = useRef<AbortController | null>(null)
  useEffect(() => () => watcher.current?.abort(), [])
  const shots = base.shots.filter(shot => selected.includes(shot.shotId))
  const needsImage = shots.some(shot => shot.imagePrompt)
  function reset() { applied(undefined); warn(undefined); quote(undefined); finish(undefined); fail(false) }
  async function insert() {
    if (!outcome) return
    pending(true)
    warn(undefined)
    try {
      applied(await api.insert(outcome.runId))
    } catch (error) {
      const code = error instanceof Error ? error.message : undefined
      if (code === 'HUA_CHAIN_STALE_INPUT' || code === 'HUA_CANVAS_FINGERPRINT_CONFLICT') warn('stalePlan')
      else if (code === 'HUA_CHAIN_WRITE_CONFLICT') warn('pendingReceipt')
      else warn('insertError')
    } finally { pending(false) }
  }
  async function execute() {
    pending(true)
    reset()
    try {
      if (offer) {
        const controller = new AbortController()
        watcher.current = controller
        finish(await api.compile(offer.input, controller.signal))
        return
      }
      const input: CompileRequest = {
        chain: 'shots_compile', locale: 'zh-Hans', idempotencyKey: uuidv7(),
        intent: {
          canvasId: api.canvasId, storyboard: { documentId: base.documentId, version: base.version },
          shotIds: shots.map(shot => shot.shotId), assets: { includeImages: true },
          video: { model: ModelKeySchema.parse(video.trim()), params: {} },
          ...(needsImage && { firstFrame: { model: ModelKeySchema.parse(image.trim()), params: {} } }),
          edits: shots.map(({ shotId, videoPrompt, imagePrompt }) =>
            ({ shotId, body: videoPrompt, firstFrame: imagePrompt ?? null })),
        },
      }
      const { amount, currency } = await api.quoteCompile(input)
      quote({ input, amount, currency })
    } catch { fail(true) } finally { pending(false) }
  }
  const candidate = outcome?.status === 'succeeded' ? outcome.candidate : undefined
  return <fieldset disabled={busy || disabled} className={css.editor} onChange={reset}>
    <legend>{t('compile')} · {t('version', { n: base.version })}</legend>
    <small>{t('textOnly')}</small>
    <div className={css.row}>{base.shots.map(({ shotId }) =>
      <button type="button" key={shotId} aria-pressed={selected.includes(shotId)} onClick={() => {
        reset()
        select(selected.includes(shotId) ? selected.filter(id => id !== shotId) : [...selected, shotId])
      }}>{shotId}</button>)}</div>
    <div className={css.row}>
      <label>{t('videoModel')}<input value={video} onChange={event => { setVideo(event.target.value) }} /></label>
      {needsImage && <label>{t('imageModel')}<input value={image} onChange={event => { setImage(event.target.value) }} /></label>}
      {offer && <strong>{t('limit')} {offer.amount} {offer.currency}</strong>}
      <button type="button" disabled={!shots.length || !video.trim() || (needsImage && !image.trim())}
        onClick={() => void execute()}>{t(busy ? 'loading' : offer ? 'authorize' : 'quoteCompile')}</button>
    </div>
    {(error || (outcome && !candidate)) && <p role="alert">{t('compileError')} {outcome && 'errorCode' in outcome && outcome.errorCode}</p>}
    {outcome?.diagnostics.map((entry, i) => <p key={i}>{entry.shotId} · {entry.code} {entry.message}</p>)}
    {candidate?.chain === 'shots_compile' && <>
      <strong>{t('report')}</strong>
      {candidate.graph.items.map(({ identity, report, nodes }) => <article key={identity.shotId} className={css.card}>
        <strong>{identity.shotId}{report.mode && ' · ' + report.mode} {report.durationSeconds && String(report.durationSeconds) + 's'}</strong>
        {nodes.map(node => <p key={node.key}>{node.nodeType === 'text' ? node.text : node.prompt}</p>)}
        {report.adjustments.map((item, i) => <p key={i}>{item.code} · {String(item.before)} → {String(item.after)}</p>)}
        {report.blockedRefs.map((item, i) => <p key={i}>{item.refKey} · {item.reason}</p>)}
        {report.issues.map((item, i) => <p key={i}>{item.severity} · {item.code} {item.message}</p>)}
      </article>)}
      {insertError && <p role="alert">{t(insertError)}</p>}
      {!receipt && <button type="button" disabled={candidate.graph.items.some(isPlanItemBlocked) || insertError === 'stalePlan'}
        onClick={() => void insert()}>{t(busy ? 'loading' : 'insert')}</button>}
      {receipt && <>
        <p role="status">{t('inserted')}</p>
        {receipt.items.map(({ identity, groupId, nodes }) => <div className={css.row} key={identity.shotId}>
          <button type="button" onClick={() => { const target = groupId ?? nodes[0]?.nodeId; if (target) api.preview(target) }}>{identity.shotId} · {t('goCanvas')}</button>
          {nodes.some(node => node.action !== 'created' && node.skipReason === 'prompt_edited') && <small>{t('preserved')}</small>}
          {nodes.some(node => node.action !== 'created' && node.staleOutput) && <small>{t('staleOutput')}</small>}
        </div>)}
      </>}
    </>}
  </fieldset>
}
