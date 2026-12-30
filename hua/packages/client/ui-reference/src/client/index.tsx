/** 参考片卡片从已记录的结果重建。仅在用户操作时打开原片或请求停止作业。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-job-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { JobId } from '@deepseek-ai/dsh-jobs/types'
import type { MediaObjectId } from '@hua/ids'
import { mediaOriginalUrl } from '@hua/ui-media/client'
import chains from '@hua/chains/remote'
import remote from '@hua/reference-video-local/remote'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { createPanelActions } from './actions.ts'
import type {} from '@hua/ui-settings-models/client'
import { ReferencePanel, type Target } from './panel.tsx'
import { useCallback, useEffect, useState } from 'react'
import { en, zh } from './locales.ts'
import { card, names, type CardData } from './meta.ts'
import css from './card.module.css'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaReference: keyof typeof zh }
}

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    'hua-reference': { readonly referenceId: string; readonly referenceSession: string }
  }
}

type Actions = { open?: (id: string) => void; cancel: (jobId: string) => Promise<'requested' | 'already-finished'> }
type Props = ToolCallViewProps & PropsLocale<'huaReference'> & InjectFace<Actions & { openModelPrice: (modelKey: string) => void }>
type Copy = Pick<Props, 't'>

// 移植 mina ReferencePanel 的分秒显示，先按十分之一秒取整，避免进位后显示 0:60。
function timecode(ms: number) {
  const tenths = Math.round(ms / 100)
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`
}

function Preview({ mediaId, at, t }: Copy & { mediaId: MediaObjectId; at: number }) {
  const [failed, setFailed] = useState(false)
  return failed ? <p role="alert">{t('unavailable')}</p>
    : <video controls preload="metadata" aria-label={t('preview')} src={mediaOriginalUrl(mediaId)}
        onLoadedMetadata={event => { event.currentTarget.currentTime = at / 1000 }} onError={() => { setFailed(true) }} />
}

function Stop({ jobId, cancel, t }: Copy & Actions & { jobId: string }) {
  const [stage, set] = useState<'idle' | 'confirm' | 'pending' | 'sent' | 'finished' | 'failed'>('idle')
  const submit = async () => {
    set('pending')
    try { set(await cancel(jobId) === 'requested' ? 'sent' : 'finished') } catch { set('failed') }
  }
  if (stage === 'sent' || stage === 'finished') return <small role="status">{t(stage)}</small>
  if (stage === 'failed') return <small role="alert">{t('cancelFailed')}</small>
  return stage === 'idle' ? <button type="button" onClick={() => { set('confirm') }}>{t('cancel')}</button>
    : <div className={css.row}>
      <button type="button" disabled={stage === 'pending'} onClick={() => void submit()}>{t(stage === 'pending' ? 'cancelling' : 'confirm')}</button>
      <button type="button" disabled={stage === 'pending'} onClick={() => { set('idle') }}>{t('keep')}</button>
    </div>
}

function Body({ data, cancel, open, t }: Copy & Actions & { data: CardData }) {
  const [selected, select] = useState<{ mediaId: MediaObjectId; at: number }>()
  const jump = (mediaId: MediaObjectId, at: number, label: string) => {
    const expanded = selected?.mediaId === mediaId && selected.at === at
    return <button type="button" key={mediaId + at} aria-expanded={expanded}
      onClick={() => { select(expanded ? undefined : { mediaId, at }) }}>{label}</button>
  }
  const run = 'state' in data ? data : 'run' in data ? data.run : undefined
  return <section className={css.card}>
    <header className={css.row}>
      <strong>{t(data.tool)}</strong>
      {'version' in data && <small>{t('version', { n: data.version })}</small>}
      {run && <span>{t(run.state)} · {t('batches', run)}</span>}
      {open && 'referenceId' in data && <button type="button" onClick={() => { open(data.referenceId) }}>{t('panel')}</button>}
    </header>
    {run?.errorCode && <p>{run.errorCode === 'HUA_REF_INVALID_OUTPUT' ? t('badBatch') : t('failed')}</p>}
    {run?.limitations?.map(note => <small key={note}>{note}</small>)}
    {selected && <Preview key={selected.mediaId + selected.at} {...selected} t={t} />}
    {data.tool === 'reference_attach' && jump(data.mediaId, 0, `${t('preview')} · ${timecode(data.durationMs)}`)}
    {data.tool === 'reference_sample' && <>
      <small>{t('frames', { n: data.timesMs.length })} · {data.limitations.join(' · ')}</small>
      <div className={css.row}>{data.timesMs.map(ms => jump(data.mediaId, ms, timecode(ms)))}</div>
    </>}
    {'focus' in data && data.focus && <small>{data.focus.map(item => t(item)).join(' · ')}</small>}
    {data.tool === 'reference_update' && data.focus.includes('cast') && <p>{data.replacements}</p>}
    {data.tool === 'reference_analyze' && <>
      <div>{data.model} · {timecode(data.startMs)}–{timecode(data.endMs)}</div>
      <p>{data.summary}</p>
      <div className={css.row}>
        {data.currency !== 'unpriced' && <strong>{t('limit')} {data.amount} {data.currency}</strong>}
        {(data.state === 'queued' || data.state === 'running') && <Stop jobId={data.jobId} cancel={cancel} t={t} />}
      </div>
    </>}
    {data.tool === 'reference_cancel' && <>
      <div>{t('spent')} {data.amount} {data.currency}</div>
      {data.unknownSpend && <small>{t('unknown')}</small>}
    </>}
    {'bindings' in data && (data.bindings.length ? data.bindings.map((item, index) =>
      <div key={item.referenceId}>{jump(item.mediaId, 0, `${t('preview')} ${index + 1} · ${timecode(item.durationMs)}`)}</div>) : t('noSources'))}
    {'shots' in data && (data.shots.length ? data.shots.map((shot, index) =>
      <div key={shot.shotId} className={css.shot}>
        {jump(data.mediaId, shot.startMs, `${t('shotNumber', { n: index + 1 })} · ${timecode(shot.startMs)}–${timecode(shot.endMs)}`)}
        <div>{[shot.framing, shot.camera, shot.action].filter(Boolean).join(' · ')}
          {shot.truncated && <small>{t('truncated')}</small>}
          {!!shot.limitations?.length && <small>{shot.limitations.join(' · ')}</small>}
        </div>
      </div>) : <small>{t('empty')}</small>)}
    {data.tool === 'reference_save' && <details>
      <summary>{t('changes')} · {data.changes.length}</summary>
      {data.changes.map((change, index) => <div key={change.shotId}>{t('changeNumber', { n: index + 1 })} · {change.fields.map(field =>
        Object.hasOwn(zh, field) ? t(field as keyof typeof zh) : t('shots')).join(' · ')}</div>)}
    </details>}
    {data.tool === 'reference_detach' && <div>{t('retained')}</div>}
  </section>
}

/** @param props - 当前工具结果和所属会话的作业操作。
 * @returns 未识别或失败时保留通用工具行。
 */
export function Card(props: Props) {
  if (props.phase !== 'result') return props.fallback
  if (props.block.isError) {
    // 缺价文案以“缺少模型价格”开头并以“（模型：…）”结尾。
    if (props.block.error?.code !== 'HUA_REF_APPROVAL_REQUIRED') return props.fallback
    const text = props.block.content.map(part => part.type === 'text' ? part.text : '').join('\n')
    const model = /缺少模型价格[\s\S]*?（模型：([^（）\n]+)）/.exec(text)?.[1]
    return model === undefined ? props.fallback : <>
      {props.fallback}
      <section className={css.card}>
        <p role="status">{props.t('priceMissingAgent', { model: model.slice(model.indexOf('/') + 1) })}</p>
        <div className={css.row}>
          <button type="button" onClick={() => { props.openModelPrice(model) }}>{props.t('priceSettings')}</button>
        </div>
      </section>
    </>
  }
  const result = card.safeParse(props.block.meta)
  if (!result.success || result.data.tool !== props.toolName) return props.fallback
  return <Body key={props.callId} data={result.data} t={props.t} cancel={props.cancel} {...props.open && { open: props.open }} />
}

type PanelFace = {
  actions: ReturnType<typeof createPanelActions>
  target: (session: string, id: string) => Target
  subscribe: (session: string, show: (id: string) => void) => () => void
}

function Tab({ useTabInfo, actions, target, t }: PropsRuntime<'sidebar.right.pane.tab'> & Copy & InjectFace<PanelFace>) {
  const params = useTabInfo().tab.navigation.params
  if (!params || !('referenceId' in params)) return <p role="status">{t('connectError')}</p>
  return <ReferencePanel key={params.referenceId} t={t} actions={actions} target={target(params.referenceSession, params.referenceId)} />
}

function Inspector({ sessionId, actions, target, subscribe, t }: PropsRuntime<'hua.canvas.inspector'> & Copy & InjectFace<PanelFace>) {
  const [current, select] = useState<Target>()
  useEffect(() => subscribe(sessionId, id => { select(target(sessionId, id)) }), [subscribe, sessionId, target])
  const close = useCallback(() => { select(undefined) }, [])
  if (!current || current.session !== sessionId) return null
  return <aside className={css.inspector}>
    <ReferencePanel key={current.id} t={t} actions={actions} target={current} close={close} />
  </aside>
}

export const inject = ['locale', 'slots', 'jobs', 'sidebarRight', 'sidebarRightTabs', 'sessions', 'remote', 'remote.canvas', 'remote.canvasLayout']

/** @param ctx - 对话工具视图、语言和当前会话的作业控制。 */
export async function apply(ctx: Context) {
  const dispose = await ctx.remote.$mount(remote)
  let release
  try { release = await ctx.remote.$mount(chains) }
  catch (error) { await dispose(); throw error }
  ctx.effect(() => ctx.locale.register('huaReference', { en, zh }), 'reference video cards')
  const inspector = new Map<string, (id: string) => void>()
  const targets = new Map<string, Target>()
  ctx.inject(['remote.reference', 'remote.chains'], scope => {
    const face: PanelFace = {
      actions: createPanelActions(scope),
      target(session, id) {
        const key = JSON.stringify([session, id])
        const current = targets.get(key)
        if (current) return current
        const next = { id, session, drafts: new Map() }
        targets.set(key, next)
        return next
      },
      subscribe(session, show) {
        inspector.set(session, show)
        return () => { inspector.delete(session) }
      },
    }
    const key = '@hua/ui-reference'
    scope.effect(() => scope.sidebarRightTabs.register({
      id: key, kind: 'hua-reference', priority: 'builtin', title: () => ctx.locale.bind('huaReference')('reference_read'),
    }), 'reference breakdown')
    scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key, locale: 'huaReference', inject: () => face,
    }, Tab))
    scope.slots.inject('hua.canvas.inspector', () => scope.slots.register({
      name: 'hua.canvas.inspector', locale: 'huaReference', inject: () => face,
    }, Inspector))
  })
  for (const key of names) {
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
      name: 'tool.call.toolview', key, locale: 'huaReference',
      inject: sessionId => ({
        open(id: string) {
          const show = inspector.get(sessionId)
          if (show) show(id)
          else ctx.sidebarRight.openContent('hua-reference', { referenceSession: sessionId, referenceId: id }, { key: id })
        },
        openModelPrice(modelKey: string) { ctx.emit('hua/models/open-price', modelKey) },
        async cancel(jobId: string) {
          const result = await ctx.jobs.kill(sessionId, brandString<JobId>(jobId))
          if (!result.ok) throw new Error(result.error.message)
          return result.value.outcome
        },
      }),
    }, Card))
  }
  return async () => { await Promise.all([dispose(), release()]) }
}
