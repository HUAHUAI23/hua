/** 从作品和故事资产读取资料与设定。 */
import { useQuery } from '@tanstack/react-query'
import type { PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import { Button, Dialog } from '@hua/ui-kit/client'
import type { Position, ScriptView } from '@hua/playbooks/types'
import { episodeLabel, formatMessage, type TranslateFn } from './locales.ts'
import styles from './workspace.module.css'

/**
 * @param props - 作品，以及打开原文、方法库和关闭弹窗的操作。
 * @returns 资料与设定弹窗。
 */
export function MaterialsDialog({ actions, navigate, view, onOpenSource, onOpenMethod, onClose, t }: {
  readonly actions: PlaybooksActions
  readonly navigate: (target: Position) => void
  readonly view: ScriptView
  readonly onOpenSource: () => void
  readonly onOpenMethod: () => void
  readonly onClose: () => void
  readonly t: TranslateFn
}) {
  const steps = view.method.stages.reduce((count, stage) => count + stage.steps.length, 0)
  const episodic = view.method.stages.filter(stage => stage.episodic)
  // 方法快照没有题材字段，按阶段和步骤声明的写作目标决定入口。
  const goals = view.method.stages.flatMap(stage => [
    stage.title, stage.deliverable, stage.instruction, ...stage.steps.flatMap(step => [step.title, step.instruction]),
  ]).join(' ')
  const cast = /人物|角色|主角|配角|\b(?:characters?|cast|protagonists?)\b/iu.test(goals)
  const bible = cast || /设定|场景|道具|世界观|\b(?:settings?|locations?|scenes?|props?|worldbuilding)\b/iu.test(goals)
  const assets = useQuery({
    queryKey: ['hua', 'playbooks', 'materials', view.scope],
    enabled: bible,
    refetchOnMount: 'always',
    queryFn: () => actions.listStoryAssets(view.scope),
  })
  function collection(people: boolean) {
    const entries = assets.data?.filter(item => (item.type === 'character') === people)
    return <details className={styles.materialGroup}>
      <summary>{t(people ? 'characterStage' : 'storyBible')}</summary>
      {assets.isError ? <p role="alert">{t('materialsError')} <Button onClick={retry}>{t('retry')}</Button></p>
        : !entries ? <p role="status">{t('detailLoading')}</p>
        : !entries.length ? <p className={styles.muted}>{t('materialsEmpty')}</p>
        : entries.map(item => <div key={item.refKey}>
          <strong>{item.name}</strong>
          {item.type !== 'character' && <small> · {t(item.type === 'scene' ? 'storyScene' : 'storyProp')}</small>}
          {item.description && <p>{item.description}</p>}
        </div>)}
    </details>
  }
  const retry = useHandler(() => { void assets.refetch() })
  return (
    <Dialog onClose={onClose} size="sm" t={t} testId="writing-materials" title={t('materials')}>
      <ul className={styles.materials}>
        <li>
          <div><strong>{t('basisSource')}</strong><p className={styles.muted}>{t('materialsSource')}</p></div>
          <Button data-modal-autofocus onClick={onOpenSource}>{t('materialsOpen')}</Button>
        </li>
        <li>
          <div>
            <strong>{view.method.name}</strong>
            <p className={styles.muted}>{formatMessage(t('materialsMethod'), { stages: view.method.stages.length, steps })}</p>
          </div>
          <Button onClick={onOpenMethod}>{t('materialsView')}</Button>
        </li>
      </ul>
      {episodic.length > 0 && <details className={styles.materialGroup}>
        <summary>{t('episodeStructure')}</summary>
        {view.episodes.map(item => <div key={item.episode}>
          <strong>{episodeLabel(t, item)}</strong>
          <div className={styles.toolbar}>
            {episodic.map(stage => {
              const step = stage.steps.findLast(entry => entry.scope === 'episode')
              if (!step) return null
              const locked = view.stages.find(progress => progress.stageId === stage.id)?.locked
              return <button key={stage.id} type="button" className={styles.tab} disabled={locked} onClick={() => {
                navigate({ stageId: stage.id, stepId: step.id, episode: item.episode })
                onClose()
              }}>{stage.title}</button>
            })}
          </div>
        </div>)}
      </details>}
      {cast && collection(true)}
      {bible && collection(false)}
    </Dialog>
  )
}
