/** 画布标题栏的「制作」入口：分集资产、分集分镜和成片清单。 */
import { useCallback, useRef, useState } from 'react'
import { QueryClientProvider, useQuery, type QueryClient } from '@tanstack/react-query'
import type { CanvasId } from '@hua/ids'
import type { ScriptId, ScriptView } from '@hua/playbooks/types'
import { Button, Dialog, Field, Select } from '@hua/ui-kit/client'
import { ComposeEditor, type ComposeMemory } from './ComposeEditor.tsx'
import { mapPlaybookErrorKey, resolveCanvasPlaybookScope } from './domain.ts'
import { EpisodeStageButtons, type EpisodeStageTarget } from './EpisodeStage.tsx'
import { formatMessage, type TranslateFn } from './locales.ts'
import { playbooksKeys, useCanvasScopesQuery, useScriptsPagesQuery, type PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

interface Props {
  readonly canvasId: CanvasId
  readonly actions: PlaybooksActions
  readonly queryClient: QueryClient
  readonly t: TranslateFn
}

/** 返回文字创作时定位到这一集的成稿步骤。 */
function episodePosition(view: ScriptView, episode: number): EpisodeStageTarget['position'] | undefined {
  const stage = view.method.stages.findLast(item => item.episodic)
  const step = stage?.steps.findLast(item => item.scope === 'episode')
  return stage && step && { stageId: stage.id, stepId: step.id, episode }
}

function EpisodeSection({ canvasId, scope, actions, close, t }: Omit<Props, 'queryClient'> & {
  readonly scope: EpisodeStageTarget['scope']
  readonly close: () => void
}) {
  const scripts = useScriptsPagesQuery(actions, scope)
  const items = scripts.data?.pages.flatMap(page => page.items) ?? []
  const [chosen, choose] = useState<ScriptId>()
  const [selected, select] = useState<number>()
  const scriptId = items.find(item => item.id === chosen)?.id ?? items[0]?.id
  const script = useQuery({
    queryKey: playbooksKeys.script(scriptId, 'production'),
    enabled: scriptId !== undefined,
    queryFn: () => {
      if (!scriptId) throw new Error('HUA_PLY_NOT_FOUND')
      return actions.readScript(scriptId)
    },
  })
  const retry = useHandler(() => { void (scripts.isError ? scripts.refetch() : script.refetch()) })
  const loadMore = useHandler(() => { void scripts.fetchNextPage() })
  const selectEpisode = useCallback((value: string) => { select(Number(value)) }, [])
  const chooseWork = useHandler((id: string) => {
    choose(items.find(item => item.id === id)?.id)
    select(undefined)
  })
  const openStage = useHandler(async (target: EpisodeStageTarget) => {
    await actions.openEpisodeStage(target)
    close()
  })
  const failed = scripts.error ?? script.error
  if (failed) {
    return <div className={styles.notice} role="alert">{t(mapPlaybookErrorKey(failed))}
      <Button onClick={retry}>{t('retry')}</Button></div>
  }
  if (scripts.isLoading) return <p className={styles.muted} role="status">{t('scriptsLoading')}</p>
  if (!scriptId) return <p className={styles.muted}>{t('productionNoWork')}</p>
  const view = script.data
  const episode = view?.episodes.find(item => item.episode === selected)?.episode ?? view?.focus.episode ?? 1
  const episodeKey = view?.episodeKeys[episode - 1]
  const position = view && episodePosition(view, episode)
  return (
    <>
      <div className={styles.productionFields}>
        <Field label={t('productionWork')}>
          <Select
            onChange={chooseWork}
            options={items.map(item => ({ value: item.id as string, label: item.title }))}
            testId="production-work"
            value={scriptId}
          />
        </Field>
        {position ? (
          <Field label={t('detailEpisodeLabel')}>
            <Select
              onChange={selectEpisode}
              options={view.episodes.map(item => ({
                value: String(item.episode), label: formatMessage(t('episodeOption'), { episode: item.episode, title: item.title }),
              }))}
              testId="production-episode"
              value={String(episode)}
            />
          </Field>
        ) : null}
      </div>
      {scripts.hasNextPage ? <Button disabled={scripts.isFetchingNextPage} onClick={loadMore} variant="ghost">{t('loadMore')}</Button> : null}
      {position && episodeKey !== undefined ? (
        <EpisodeStageButtons
          open={openStage}
          t={t}
          target={{ canvasId, scope, scriptId: view.id, scriptTitle: view.title, episodeKey, position }}
        />
      ) : view ? <p className={styles.muted}>{t('productionNoEpisodes')}</p> : <p className={styles.muted} role="status">{t('detailLoading')}</p>}
    </>
  )
}

function ProductionDialog({ canvasId, actions, memory, close, t }: Omit<Props, 'queryClient'> & {
  readonly memory: ComposeMemory
  readonly close: () => void
}) {
  const canvases = useCanvasScopesQuery(actions)
  const canvas = canvases.data?.find(item => item.id === canvasId)
  const retry = useHandler(() => { void canvases.refetch() })
  return (
    <Dialog onClose={close} size="lg" t={t} testId="canvas-production-dialog" title={t('production')}>
      {canvases.isError ? (
        <div className={styles.notice} role="alert">{t('scopeError')} <Button onClick={retry}>{t('retry')}</Button></div>
      ) : !canvas ? <p className={styles.muted} role="status">{t('loadingScopes')}</p> : (
        <div className={styles.production}>
          <section aria-label={t('stageGroup')}>
            <h3>{t('stageGroup')}</h3>
            <EpisodeSection actions={actions} canvasId={canvasId} close={close}
              scope={resolveCanvasPlaybookScope(canvas.id, canvas.projectId)} t={t} />
          </section>
          {actions.compose ? (
            <section aria-label={t('composeTitle')}>
              <h3>{t('composeTitle')}</h3>
              {canvas.projectId
                ? <ComposeEditor actions={actions.compose} key={canvas.projectId} memory={memory} scope={{ projectId: canvas.projectId, canvasId }} t={t} />
                : <p className={styles.muted}>{t('composeProject')}</p>}
            </section>
          ) : null}
        </div>
      )}
    </Dialog>
  )
}

/**
 * 关闭弹窗后成片清单的草稿和提交回执仍保留，切换画布时清空。
 * @param props - 当前画布、Host 操作与词典。
 * @returns 「制作」按钮及其弹窗。
 */
export function CanvasProduction({ canvasId, actions, queryClient, t }: Props) {
  const [open, setOpen] = useState(false)
  const memory = useRef<ComposeMemory>({})
  const close = useCallback(() => { setOpen(false) }, [])
  return (
    <QueryClientProvider client={queryClient}>
      <button aria-haspopup="dialog" data-testid="canvas-production" onClick={() => { setOpen(true) }} type="button">{t('production')}</button>
      {open ? <ProductionDialog actions={actions} canvasId={canvasId} close={close} memory={memory.current} t={t} /> : null}
    </QueryClientProvider>
  )
}
