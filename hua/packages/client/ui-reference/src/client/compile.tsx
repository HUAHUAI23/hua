/** 编译仅使用选中的已存镜头和模型，插入画布需单独确认。 */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { shotGuidance, shotLabel, shotReport } from '@hua/ui-kit/client'
import { isPlanItemBlocked, shotTiming, ModelKeySchema, type InsertPlanResult, type ShotId } from '@hua/contracts'
import { uuidv7 } from '@hua/ids'
import type { EditorDraft } from '@hua/reference-video-local/types'
import { useEffect, useRef, useState } from 'react'
import type { CompileRequest, Connection } from './actions.ts'
import css from './card.module.css'

// 面板刷新只保留当前文档版本的选择，报告和回执始终从 Host 重读。
export type CompileTarget = {
  preview?: Pick<EditorDraft, 'documentId' | 'version'> & {
    runId: Parameters<Connection['insert']>[0]
    selected: ShotId[]
    video: string
    image: string
  }
}

type Props = { target: CompileTarget } & Pick<PropsLocale<'huaReference'>, 't'> & { api: Connection; base: EditorDraft; disabled: boolean }

export function Compile({ api, base, t, disabled, target }: Props) {
  const [saved] = useState(() => {
    const preview = target.preview
    return preview && preview.documentId === base.documentId && preview.version === base.version ? preview : undefined
  })
  const [selected, select] = useState<ShotId[]>(saved?.selected ?? [])
  const [video, setVideo] = useState(saved?.video ?? '')
  const [image, setImage] = useState(saved?.image ?? '')
  const [outcome, finish] = useState<Awaited<ReturnType<Connection['compile']>>>()
  const [receipt, applied] = useState<InsertPlanResult>()
  const [insertError, warn] = useState<'stalePlan' | 'pendingReceipt' | 'insertError'>()
  const [busy, pending] = useState(!!saved)
  const [error, fail] = useState(false)
  const watcher = useRef<AbortController | null>(null)
  useEffect(() => {
    if (!saved) return
    let active = true
    void api.readPlan(saved.runId).then(next => {
      if (!active) return
      finish(next)
      applied(next.receipts.find(item => item.kind === 'plan')?.result)
    }, () => { if (active) fail(true) }).finally(() => { if (active) pending(false) })
    return () => { active = false }
  }, [api, saved])
  useEffect(() => () => watcher.current?.abort(), [])
  const shots = base.shots.filter(shot => selected.includes(shot.shotId))
  const numbers = new Map(base.shots.map((shot, index) => [shot.shotId, index + 1]))
  const needsImage = shots.some(shot => shot.imagePrompt)
  function reset() { delete target.preview; applied(undefined); warn(undefined); finish(undefined); fail(false) }
  async function adjust() {
    if (!outcome) return
    pending(true)
    fail(false)
    try {
      finish(await api.adjustDurations(outcome.runId))
    } catch (error) {
      if (error instanceof Error && error.message === 'HUA_CHAIN_STALE_INPUT') warn('stalePlan')
      else fail(true)
    } finally { pending(false) }
  }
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
      const controller = new AbortController()
      watcher.current = controller
      const next = await api.compile(input, controller.signal)
      if (controller.signal.aborted) return
      if (next.status === 'succeeded' && next.candidate.chain === 'shots_compile') {
        target.preview = { documentId: base.documentId, version: base.version, runId: next.runId, selected, video, image }
      }
      finish(next)
    } catch { fail(true) } finally { pending(false) }
  }
  const candidate = outcome?.status === 'succeeded' ? outcome.candidate : undefined
  return <fieldset disabled={busy || disabled} className={css.editor} onChange={reset}>
    <legend>{t('compile')} · {t('version', { n: base.version })}</legend>
    <small>{t('textOnly')}</small>
    <div className={css.row}>{base.shots.map(({ shotId }, i) =>
      <button type="button" key={shotId} aria-pressed={selected.includes(shotId)} onClick={() => {
        reset()
        select(selected.includes(shotId) ? selected.filter(id => id !== shotId) : [...selected, shotId])
      }}>{shotLabel(t, i + 1)}</button>)}</div>
    <div className={css.row}>
      <label>{t('videoModel')}<input value={video} onChange={event => { setVideo(event.target.value) }} /></label>
      {needsImage && <label>{t('imageModel')}<input value={image} onChange={event => { setImage(event.target.value) }} /></label>}
      <button type="button" disabled={!shots.length || !video.trim() || (needsImage && !image.trim())}
        onClick={() => void execute()}>{t(busy ? 'loading' : 'startCompile')}</button>
    </div>
    {(error || (outcome && !candidate)) && <p role="alert">{t('compileError')}</p>}
    {outcome?.diagnostics.map((entry, i) => <p key={i}>{t(shotGuidance(entry.code))}</p>)}
    {candidate?.chain === 'shots_compile' && <>
      <strong>{t('report')}</strong>
      {candidate.graph.items.map((item, index) => {
        const { identity, report, nodes } = item
        const display = shotReport(t, report)
        const timing = shotTiming(report)
        return <article key={identity.shotId} className={css.card}>
          <strong>{shotLabel(t, numbers.get(identity.shotId) ?? index + 1, item)}
            {display.mode && ' · ' + display.mode}
            {!receipt && display.status && ' · ' + display.status}</strong>
          {nodes.map(node => <p key={node.key}>{node.nodeType === 'text' ? node.text : node.prompt}</p>)}
          {timing && <p>{t('shotTiming', { requested: timing.requested, options: display.options })}
            {timing.needsAdjustment && ' · ' + t('nearestTiming', { seconds: timing.seconds })}</p>}
          {report.blockedRefs.map(ref => <p key={ref.refKey}>{t(shotGuidance(ref.reason))}</p>)}
          {display.notes.map(message => <p key={message}>{message}</p>)}
        </article>
      })}
      {!receipt && candidate.graph.items.some(({ report }) => shotTiming(report)?.needsAdjustment) &&
        <button type="button" disabled={insertError === 'stalePlan'} onClick={() => void adjust()}>
          {t(busy ? 'adjustingDurations' : 'adjustDurations')}
        </button>}
      {insertError && <p role="alert">{t(insertError)}</p>}
      {!receipt && <button type="button" disabled={candidate.graph.items.some(isPlanItemBlocked) || insertError === 'stalePlan'}
        onClick={() => void insert()}>{t(busy ? 'loading' : 'insert')}</button>}
      {receipt && <>
        <p role="status">{t('inserted')}</p>
        {receipt.items.map(({ identity, groupId, nodes }, index) => <div className={css.row} key={identity.shotId}>
          <button type="button" onClick={() => { const target = groupId ?? nodes[0]?.nodeId; if (target) api.preview(target) }}>{shotLabel(t, numbers.get(identity.shotId) ?? index + 1)} · {t('goCanvas')}</button>
          {nodes.some(node => node.action !== 'created' && node.skipReason === 'prompt_edited') && <small>{t('preserved')}</small>}
          {nodes.some(node => node.action !== 'created' && node.staleOutput) && <small>{t('staleOutput')}</small>}
        </div>)}
      </>}
    </>}
  </fieldset>
}
