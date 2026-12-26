/** 详情和导入确认展示同一份方法内容。 */
import { MethodModules } from './MethodModules.tsx'
import type { MethodDefinition } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

/** @param props - 已通过 Host 检查的方法，或随应用提供的内置方法。 */
export function MethodPreview({ method, t }: { method: MethodDefinition; t: TranslateFn }) {
  const stage = method.stages.find(item => item.id === method.delivery.stageId)
  const step = stage?.steps.find(item => item.id === method.delivery.stepId)
  const delivery = [...new Set([stage?.title, step?.title])].filter(Boolean).join(' / ')
  return <div className={styles.methodPreview}>
    <strong>{method.name}</strong>
    {method.description && <p>{method.description}</p>}
    <p>{formatMessage(t('methodStats'), {
      stages: method.stages.length, steps: method.stages.reduce((count, item) => count + item.steps.length, 0), modules: method.modules?.length ?? 0,
    })}</p>
    <p>{t(method.language === 'en' ? 'languageEn' : 'languageZh')} · {t('methodDelivery')}: {delivery}</p>
    <ol className={styles.stageOutlineList}>
      {method.stages.map(item => <li key={item.id} className={styles.stageOutlineItem}>
        <div className={styles.stageOutlineHead}>
          <strong>{item.title}</strong>
          <span className={styles.stageBadge}>{item.episodic
            ? formatMessage(t('methodEpisodic'), { batchSize: item.episodic.batchSize, continuity: item.episodic.continuity })
            : t('methodSeriesStage')}</span>
        </div>
        {item.instruction && <p>{item.instruction}</p>}
        {item.steps.map(entry => <details key={entry.id}>
          <summary>{entry.title}</summary>
          <p>{entry.instruction}</p>
        </details>)}
      </li>)}
    </ol>
    <MethodModules method={method} t={t} />
  </div>
}
