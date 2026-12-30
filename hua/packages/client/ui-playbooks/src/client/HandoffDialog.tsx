/** 交接在所选工作区的新会话中预填制作要求，正文由助手工具从定稿版本读取。 */
import { useCallback, useMemo, useLayoutEffect, useRef, useState } from 'react'
import type { ScriptView } from '@hua/playbooks/types'
import { Button, Dialog, FormDialog, Notice, ToolbarButton } from '@hua/ui-kit/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Switch, IconChevronDownOutlineRegular, IconLinkOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PlaceStore } from './place.ts'
import { useHandler } from './useHandler.ts'
import { UnconfirmedReferences } from './handoffLibraries.ts'
import { handoffSummary } from './handoffReference.tsx'
import { episodeLabel, formatMessage, type TranslateFn } from './locales.ts'
import { useCanvasScopesQuery, type PlaybooksActions, type PlaybookCanvasSummary } from './queries.ts'
import styles from './workspace.module.css'

/** 主面板提供工作区列表与底座的目录选择器。 */
export interface Destinations {
  readonly items: readonly Pick<WorkspaceView, 'workspaceId' | 'title' | 'path'>[]
  readonly current?: WorkspaceId
  readonly renderFactorySlot?: PropsRenderFactories['renderFactorySlot']
}

function productionTitle(t: TranslateFn, title: string, chosen: readonly { episode: number | null }[]): string {
  const ranges: { first: number, last: number }[] = []
  for (const { episode } of chosen) {
    if (episode === null) continue
    const previous = ranges.at(-1)
    if (previous && previous.last + 1 === episode) previous.last = episode
    else ranges.push({ first: episode, last: episode })
  }
  if (!ranges.length) return formatMessage(t('productionTitle'), { title })
  const episodes = ranges.map(({ first, last }) => first === last ? String(first) : `${first}–${last}`).join(t('listSeparator'))
  return formatMessage(t(chosen.length === 1 ? 'productionEpisode' : 'productionEpisodes'), { title, episodes })
}

interface Props {
  view: ScriptView
  actions: PlaybooksActions
  destinations: Destinations | undefined
  place: PlaceStore
  t: TranslateFn
  onClose: () => void
  onReady: () => void
}

/** @param props - 当前作品的交付步骤与制作工作区。 */
export function HandoffDialog({ view, actions, destinations, place, t, onClose, onReady }: Props) {
  const [selected, select] = useState([view.focus.episode])
  const [includeBooks, setIncludeBooks] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const toggle = useHandler(() => { setOpen(!open) })
  const [picked, setPicked] = useState<WorkspaceId>()
  const workspaces = destinations?.items ?? []
  const previous = place.read().handoffs?.[view.id]
  const target = picked ? workspaces.find(item => item.workspaceId === picked)
    : workspaces.find(item => item.workspaceId === previous)
      ?? workspaces.find(item => item.workspaceId === destinations?.current) ?? workspaces[0]
  const active = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    const controller = new AbortController()
    active.current = controller
    return () => { controller.abort() }
  }, [])
  const drafts = useMemo(() => new Map(view.finalDrafts.map(draft => [draft.episode, draft])), [view.finalDrafts])
  const items = useMemo(() => view.focus.episode === null ? [{ episode: null, title: view.title }] : view.episodes, [view])
  const chosen = useMemo(() => items.filter(item => selected.includes(item.episode) && drafts.has(item.episode)), [items, selected, drafts])
  const submit = useCallback(async () => {
    const signal = active.current?.signal
    if (!target || !signal || busy || !chosen.length) return
    setBusy(true)
    setError(undefined)
    try {
      const workTitle = view.title.replace(/[\r\n]+/gu, ' ')
      const lines = await Promise.all(chosen.map(async ({ episode }) => {
        const draft = drafts.get(episode)
        const { version, documentId } = await actions.handoff(view.id, episode)
        if (draft?.documentId !== documentId || draft.version !== version) return
        const title = episode === null ? workTitle : formatMessage(t('episodeDefaultTitle'), { episode })
        return formatMessage(t('handoffDraft'), { title, version, documentId })
      }))
      signal.throwIfAborted()
      if (lines.includes(undefined)) {
        setError(t('handoffFailed'))
        return
      }
      const message = [formatMessage(t('handoffWork'), { title: workTitle }), ...lines,
        formatMessage(t('handoffReference'), { id: view.id })].join('\n')
      const summary = handoffSummary(message)
      if (!summary) {
        setError(t('handoffFailed'))
        return
      }
      await actions.startProduction(target.workspaceId, productionTitle(t, workTitle, chosen), message, summary, signal, ...(includeBooks ? [view.id] : []))
      place.write({ handoffs: { ...place.read().handoffs, [view.id]: target.workspaceId } })
      if (!signal.aborted) onReady()
    } catch (cause) {
      if (cause instanceof UnconfirmedReferences) {
        const message = formatMessage(t('handoffCheckBooks'), {
          workspace: target.path || workspaceName(target.title, t), libraries: cause.libraries.join(t('listSeparator')),
        })
        if (signal.aborted) window.alert(message)
        else setError(message)
      } else {
        setError(t('handoffFailed'))
      }
    } finally {
      setBusy(false)
    }
  }, [includeBooks, actions, busy, chosen, drafts, onReady, place, t, target, view])
  const prepare = useCallback(() => { void submit() }, [submit])

  return <FormDialog title={t('barHandoff')} t={t} testId="handoff-dialog" onClose={onClose}
    busy={busy} submitLabel={t('handoffPrepare')} submitDisabled={!chosen.length || !target}
    error={error} onSubmit={prepare}>
    <div className={styles.episodeRow}>
      <span>{t('handoffWorkspace')}</span>
      <Button type="button" disabled={busy} aria-haspopup="menu" aria-expanded={open} ref={anchorRef}
        data-testid="handoff-workspace" title={target?.path} onClick={toggle}>
        <span className={styles.destinationName}>{target ? workspaceName(target.title, t) : t('handoffSelect')}</span>
        <IconChevronDownOutlineRegular aria-hidden="true" size={16} />
      </Button>
      {destinations?.renderFactorySlot?.('workspace.picker', {
        open, anchorRef, selectedId: target?.workspaceId,
        onPick: id => { setOpen(false); setPicked(id) },
        onClose: () => { setOpen(false) },
      })}
    </div>
    <Notice tone="info">{t(view.focus.episode === null ? 'handoffSingle' : 'handoffChoose')}</Notice>
    <ul className={styles.episodeList}>
      {items.map(item => {
        const { episode } = item
        const draft = drafts.get(episode)
        return <li key={episode ?? view.id} className={styles.episodeRow}>
          <label className={styles.episodeName}>
            {episode !== null && <input type="checkbox" disabled={!draft || busy}
              checked={!!draft && selected.includes(episode)} onChange={event => {
                select(event.target.checked ? [...selected, episode] : selected.filter(number => number !== episode))
              }} />}
            {item.episode === null ? item.title : episodeLabel(t, item)}
          </label>
          <span>{draft ? formatMessage(t('adoptedDraft'), { version: draft.version }) : t('handoffMissing')}</span>
        </li>
      })}
    </ul>
    <div className={styles.episodeRow}><span>{t('handoffBooks')}</span>
      <Switch label={t('handoffBooks')} disabled={busy} checked={includeBooks} onChange={setIncludeBooks}/>
    </div>
    <p className={styles.actionHint}>{t('handoffSession')}</p>
  </FormDialog>
}

function workspaceName(title: string, t: TranslateFn) {
  return title === 'default-workspace' ? t('defaultWorkspace') : title
}

/** @param props - 作品的当前定稿及可打开的制作画布。 */
export function ProductionCanvases({ view, actions, t }: Pick<Props, 'view' | 'actions' | 't'>) {
  const [open, setOpen] = useState(false)
  const query = useCanvasScopesQuery(actions)
  const retry = useHandler(() => { void query.refetch() })
  const show = useHandler(() => { setOpen(true) })
  const close = useHandler(() => { setOpen(false) })
  const canvases = query.data?.filter(item => item.draft?.scriptId === view.id)
  if (query.isError) return <Button title={t('scopeError')} onClick={retry}>{t('retry')}</Button>
  if (!canvases?.length) return null
  return <>
    <ToolbarButton label={t('productionCanvases')} onClick={show}>
      <IconLinkOutlineRegular aria-hidden="true" size={16} />
    </ToolbarButton>
    {open && <Dialog title={t('productionCanvases')} size="md" onClose={close} t={t}>
      <ul className={styles.episodeList}>
        {canvases.map(canvas => <ProductionRow key={canvas.id} canvas={canvas} view={view} actions={actions} t={t} />)}
      </ul>
    </Dialog>}
  </>
}

function ProductionRow({ canvas, view, actions, t }: Pick<Props, 'view' | 'actions' | 't'> & { canvas: PlaybookCanvasSummary }) {
  const { id, title, draft, workspaceTitle } = canvas
  const open = useHandler(() => { actions.openCanvas(id) })
  if (!draft) return null
  const current = view.finalDrafts.some(item => item.documentId === draft.documentId && item.version === draft.version)
  const version = formatMessage(t(current ? 'productionLatest' : 'productionOld'), { version: draft.version })
  return <li className={styles.episodeRow}>
    <div>
      {title}
      <div className={styles.actionHint}>{[workspaceTitle && workspaceName(workspaceTitle, t), version].filter(Boolean).join(' · ')}</div>
    </div>
    <Button onClick={open}>{t('backToCanvas')}</Button>
  </li>
}
