/** 文字创作列表中的分集资产与分镜入口。 */
import { useCallback, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ScriptId, ScriptView } from '@hua/playbooks/types'
import { Button, Dialog, Field, Select } from '@hua/ui-kit/client'
import { mapPlaybookErrorKey } from './domain.ts'
import { EpisodeStageButtons, type EpisodeStageTarget } from './EpisodeStage.tsx'
import { episodeLabel, type TranslateFn } from './locales.ts'
import { playbooksKeys, useScriptsPagesQuery, type PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'
import library from './playbooks.module.css'

interface Props {
  readonly canvasId: EpisodeStageTarget['canvasId']
  readonly scope: EpisodeStageTarget['scope']
  readonly actions: PlaybooksActions
  readonly t: TranslateFn
}

/** 返回文字创作时定位到这一集的成稿步骤。 */
function episodePosition(view: ScriptView, episode: number): EpisodeStageTarget['position'] | undefined {
  const stage = view.method.stages.findLast(item => item.episodic)
  const step = stage?.steps.findLast(item => item.scope === 'episode')
  return stage && step && { stageId: stage.id, stepId: step.id, episode }
}

function EpisodeSection({ canvasId, scope, actions, close, t }: Props & {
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
                value: String(item.episode), label: episodeLabel(t, item),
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

/**
 * @param props - 文字创作当前画布、作品范围、操作与词典。
 * @returns 作品与分集选择器及两个分区入口。
 */
export function EpisodeLibrary(props: Props) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const { t } = props
  return (
    <>
      <button aria-haspopup="dialog" className={library.secondaryButton} data-testid="writing-episodes"
        onClick={() => { setOpen(true) }} type="button">{t('stageGroup')}</button>
      {open ? (
        <Dialog size="lg" onClose={close} t={t} testId="writing-episodes-dialog" title={t('stageGroup')}>
          <div className={styles.production}>
            <EpisodeSection {...props} close={close} />
          </div>
        </Dialog>
      ) : null}
    </>
  )
}
