/** 方法详情与草稿编辑器共用的目录和概要。 */
import { useLayoutEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MethodDefinition, StageDefinition, StepDefinition, StepRef } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

type Outline = Pick<MethodDefinition, 'stages' | 'modules'>

/**
 * @param method - 方法或尚未保存的草稿。
 * @param t - 界面文案。
 * @returns 方法名称下的一行概要。
 */
export function methodSummary(method: Outline & { delivery?: StepRef | undefined }, t: TranslateFn) {
  const stage = method.stages.find(item => item.id === method.delivery?.stageId)
  const step = stage?.steps.find(item => item.id === method.delivery?.stepId)
  const result = stage && step && outputName(stage, step)
  const counts = formatMessage(t('methodStats'), {
    stages: method.stages.length,
    steps: method.stages.reduce((count, item) => count + item.steps.length, 0),
    modules: method.modules?.length ?? 0,
  })
  return result ? counts + ' · ' + formatMessage(t('finalOutput'), { result }) : counts
}

/**
 * @param stage - 所在阶段。
 * @param step - 当前步骤。
 * @returns 末步可自定义产出名，其他步骤使用标题。
 */
export function outputName(stage: StageDefinition, step: StepDefinition) {
  return stage.steps.at(-1) === step && stage.deliverable ? stage.deliverable : step.title
}

interface Props {
  method: Outline
  stage: StageDefinition | undefined
  step: StepDefinition | undefined
  t: TranslateFn
  modulesOpen: boolean
  onModules: () => void
  onSelect: (stage: StageDefinition, step?: StepDefinition) => void
  onMove?: (stage: number, to: number, step?: number) => void
  children?: ReactNode
}

/** @param props - 当前步骤、模块库入口与编辑时可用的排序操作。 */
export function MethodOutline({ method, stage, step, t, modulesOpen, onModules, onSelect, onMove, children }: Props) {
  const current = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [step?.id, modulesOpen])
  const dragging = useRef<{ stage: number; step: number | undefined } | null>(null)
  function drag(i: number, j: number | undefined, title: string): ButtonHTMLAttributes<HTMLButtonElement> {
    if (!onMove) return {}
    const accepts = () => dragging.current && (j === undefined ? dragging.current.step === undefined
      : dragging.current.stage === i && dragging.current.step !== undefined)
    return {
      draggable: true,
      onDragStart(event) {
        dragging.current = { stage: i, step: j }
        event.dataTransfer.setData('text/plain', title)
      },
      onDragEnd() { dragging.current = null },
      onDragOver(event) { if (accepts()) event.preventDefault() },
      onDrop(event) {
        if (!accepts() || !dragging.current) return
        event.preventDefault()
        onMove(dragging.current.stage, j ?? i, dragging.current.step)
        dragging.current = null
      },
    }
  }
  return <nav className={styles.stageNav} aria-label={t('stageList')}>
    {method.stages.map((item, i) => <div key={item.id} className={styles.outlineStage}>
      <button type="button" {...drag(i, undefined, item.title)} title={onMove ? t('dragStage') : item.title}
        aria-current={!modulesOpen && stage === item ? 'page' : undefined}
        aria-label={`${i + 1} · ${item.title || t('missingTitle')} · ${formatMessage(t('methodStepsCount'), { count: item.steps.length })}`}
        onClick={() => { onSelect(item, item.steps[0]) }}>
        <span>{i + 1}</span><strong>{item.title || t('missingTitle')}</strong>
      </button>
      {item.steps.map((entry, j) => <button type="button" key={entry.id} title={entry.title}
        ref={entry === step && !modulesOpen ? current : undefined}
        aria-label={`${i + 1}.${j + 1} ${entry.title || t('missingTitle')}`}
        {...drag(i, j, entry.title)} aria-current={!modulesOpen && entry === step ? 'step' : undefined}
        onClick={() => { onSelect(item, entry) }}>
        <span>{i + 1}.{j + 1}</span><span>{entry.title || t('missingTitle')}</span>
      </button>)}
    </div>)}
    {children}
    <button type="button" aria-current={modulesOpen ? 'page' : undefined} onClick={onModules}>
      <IconLayersOutlineRegular size={16} /><span>{t('moduleEditor')}</span><small>{method.modules?.length ?? 0}</small>
    </button>
  </nav>
}
