/** 当前阶段的步骤条。移植 mina StepRail 的序号、勾选、横向滚动与当前项定位。 */
import { useEffect, useRef } from 'react'
import { IconCheckOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Position } from '@hua/playbooks/types'
import type { PlaybooksLocaleKey, TranslateFn } from './locales.ts'
import type { StepItem, StepStatus } from './progress.ts'
import styles from './workspace.module.css'

const LABELS = {
  done: 'stepDone', edited: 'stepEdited', redo: 'stepRedo', ready: 'stepReady', waiting: 'stepWaiting',
  writing: 'stepWriting', review: 'stepReview', unknown: 'stepUnknown',
} as const satisfies Record<StepStatus, PlaybooksLocaleKey>

/** 未开始和未解锁由序号的颜色表达，其余状态写出文字。 */
const SPOKEN: ReadonlySet<StepStatus> = new Set(['edited', 'redo', 'writing', 'review', 'unknown'])

/**
 * @param props - 步骤与选择回调。前置稿件未完成的步骤不可进入。
 * @returns 可横向滚动的步骤导航。
 */
export function StepRail({ steps, onSelect, t }: {
  readonly steps: readonly StepItem[]
  readonly onSelect: (position: Position) => void
  readonly t: TranslateFn
}) {
  const current = useRef<HTMLButtonElement>(null)
  const active = steps.find(step => step.current)
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [active?.position.stageId, active?.position.stepId])

  return (
    <nav aria-label={t('stepNav')} className={styles.steps}>
      {steps.map(step => (
        <button
          aria-current={step.current ? 'step' : undefined}
          className={styles.step}
          data-status={step.status}
          disabled={step.status === 'waiting' && !step.current}
          key={step.position.stepId}
          onClick={() => { onSelect(step.position) }}
          ref={step.current ? current : undefined}
          title={`${step.title} · ${t(LABELS[step.status])}`}
          type="button"
        >
          <span className={styles.stepMark}>
            {step.status === 'done' ? <IconCheckOutlineRegular aria-hidden="true" size={10} /> : step.no}
          </span>
          <span className={styles.stepTitle}>{step.title}</span>
          {SPOKEN.has(step.status) ? <span className={styles.stepStatus}>{t(LABELS[step.status])}</span>
            : <span className={styles.srOnly}>{t(LABELS[step.status])}</span>}
        </button>
      ))}
    </nav>
  )
}
