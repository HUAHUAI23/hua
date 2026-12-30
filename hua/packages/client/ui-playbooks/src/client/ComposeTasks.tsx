/** 任务订阅与清单编辑独立，卸载时只关闭订阅。 */
import { useEffect, useState } from 'react'
import type { ComposeProgress, ComposeProject, ComposeSaveResult } from '@hua/compose/types'
import type { ComposeActions } from './queries.ts'
import type { TranslateFn } from './locales.ts'
import css from './compose.module.css'
import styles from './playbooks.module.css'

interface Props {
  actions: ComposeActions
  owner: ComposeProject
  t: TranslateFn
}

const stages = {
  check: 'composeChecking', transcode: 'composeTranscode', join: 'composeJoin', mix: 'composeMix',
  subtitle: 'composeSubtitle', mux: 'composeMux', import: 'composeImport',
} as const
const statuses = {
  queued: 'composeQueued', running: 'composeRunning', failed: 'composeFailedTask',
  cancelled: 'composeCancelled', succeeded: 'composeSucceeded',
} as const

function TaskRow({ task, actions, owner, t }: Props & { task: ComposeProgress }) {
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const active = task.status === 'running' || task.status === 'queued'
  async function cancel() {
    setPending(true)
    setFailed(false)
    try {
      await actions.cancel({ ...owner, taskId: task.taskId })
    } catch {
      setPending(false)
      setFailed(true)
    }
  }
  return <div className={css.row}>
    <span>{t(statuses[task.status])}</span>
    {(active || task.errorCode) && <span>{t(stages[task.stage])} {task.completed}/{task.total}</span>}
    {active && <progress aria-label={t('composeRunning')} max={task.total || 1} value={task.completed} />}
    {task.errorCode && <span role="alert">{task.itemIndex !== undefined && t('composeClip') + ' ' + String(task.itemIndex + 1) + ' · '}
      {t(task.errorCode === 'HUA_COMPOSE_NO_SPACE' ? 'composeSpace' : 'composeRetryTask')}</span>}
    {active && <button type="button" disabled={pending} className={styles.secondaryButton}
      onClick={() => { void cancel() }}>{pending ? t('composeCancelling') : t('cancel')}</button>}
    {active && failed && <span role="alert">{t('composeFailed')}</span>}
  </div>
}

function Preview({ task, actions, owner, jianyingConnected, allowMaterialsExport, t }: Props & {
  task: ComposeProgress
  jianyingConnected: boolean
  allowMaterialsExport: boolean
}) {
  const [missing, setMissing] = useState(false)
  const [saveState, setSaveState] = useState<ComposeSaveResult | { kind: 'saving' | 'failed' }>({ kind: 'cancelled' })
  const [materialsState, setMaterialsState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [connected, setConnected] = useState(jianyingConnected)
  useEffect(() => { setConnected(jianyingConnected) }, [jianyingConnected])
  async function save() {
    setSaveState({ kind: 'saving' })
    try {
      setSaveState(await actions.save({ ...owner, taskId: task.taskId }))
    } catch {
      setSaveState({ kind: 'failed' })
    }
  }
  async function exportMaterials() {
    setMaterialsState('saving')
    try {
      const outcome = await actions.exportMaterials({ ...owner, taskId: task.taskId })
      if (outcome.kind === 'saved') {
        setConnected(outcome.jianyingConnected)
        setMaterialsState('saved')
      } else if (outcome.kind === 'cancelled') {
        setMaterialsState('idle')
      } else {
        setMaterialsState('failed')
      }
    } catch {
      setMaterialsState('failed')
    }
  }
  const desktop = 'dshDesktop' in globalThis
  return <div className={css.movie}>
    <video controls playsInline preload="metadata" src={task.previewUrl} aria-label={t('composePreview')}
      onError={() => { setMissing(true) }} onCanPlay={() => { setMissing(false) }} />
    {missing && <span role="alert">{t('composeMissing')}</span>}
    <div className={css.row}>
      <strong>{t('composePreview')}</strong>
      {desktop && allowMaterialsExport && <button type="button" className={styles.secondaryButton}
        disabled={materialsState === 'saving'} onClick={() => { void exportMaterials() }}>
        {t(materialsState === 'saving' ? 'composeExportingMaterials' : 'composeExportMaterials')}
      </button>}
      {desktop
        ? <button type="button" className={styles.secondaryButton} disabled={saveState.kind === 'saving'}
            onClick={() => { void save() }}>{t(saveState.kind === 'saving' ? 'composeSaving' : 'composeSave')}</button>
        : <a className={styles.secondaryButton} href={task.previewUrl} download={task.fileName ?? t('composePreview') + '.mp4'}>{t('composeDownload')}</a>}
      {materialsState === 'failed' && <span role="alert">{t('composeMaterialsFailed')}</span>}
      {materialsState === 'saved' && <span role="status">{t('composeMaterialsSaved')}</span>}
      {saveState.kind === 'failed' && <span role="alert">{t('composeSaveFailed')}</span>}
      {saveState.kind === 'saved' && <span role="status">{t('composeSaved')} {saveState.fileName}</span>}
    </div>
    {desktop && allowMaterialsExport && !connected && <p className={css.note}>{t('composeMaterialsHint')}</p>}
  </div>
}

/**
 * @param props - 项目范围、远程操作与词典。
 * @returns 最近任务与最近成功的 MED 原件。
 */
export function ComposeTasks(props: Props & {
  taskId: string | undefined
  editing: boolean
  submitted: boolean
  jianyingConnected: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const { actions, owner, t } = props
  const [tasks, setTasks] = useState<readonly ComposeProgress[]>([])
  const [disconnected, setDisconnected] = useState(false)
  const [generation, setGeneration] = useState(0)
  const retry = () => { setGeneration(value => value + 1) }

  useEffect(() => actions.onReset(retry), [actions])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function watch() {
      try {
        for await (const batch of actions.watch(owner, signal)) {
          if (signal.aborted) return
          setDisconnected(false)
          setTasks(previous => {
            const latest = batch.map(task => {
              const old = previous.find(item => item.taskId === task.taskId)
              return old && old.statusVersion >= task.statusVersion ? old : task
            })
            const preview = previous.find(task => task.previewUrl)
            return preview && !latest.some(task => task.previewUrl) ? [...latest, preview] : latest
          })
        }
      } catch {
        // Both transport failure and unexpected stream completion require a fresh snapshot.
      }
      if (!signal.aborted) setDisconnected(true)
    }
    void watch()
    return () => { controller.abort() }
  }, [actions, owner, generation])

  const current = tasks.find(task => task.taskId === props.taskId)
  const preview = current?.previewUrl ? current : tasks.find(task => task.previewUrl)
  const showPreview = !props.editing || expanded || !!current?.previewUrl
  return <>
    {disconnected && <div role="alert">{t('composeSyncFailed')}
      <button type="button" className={styles.secondaryButton} onClick={retry}>{t('retry')}</button>
    </div>}
    {tasks.length > 0 && <div className={css.row}>
      {tasks.filter((task, i) => (current ? task === current : i === 0) || task.status === 'queued' || task.status === 'running')
        .map(task => <TaskRow key={task.taskId} task={task} {...props} />)}
      {preview && props.editing && !current?.previewUrl &&
        <button type="button" className={styles.inlineButton} aria-expanded={expanded}
          onClick={() => { setExpanded(!expanded) }}>{t('composePreview')}</button>}
    </div>}
    {preview && showPreview && <Preview key={preview.taskId} task={preview}
      allowMaterialsExport={!props.editing || props.submitted} {...props} />}
  </>
}
