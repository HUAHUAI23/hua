/** 作品的原文与写作方法入口。 */
import { Button, Dialog } from '@hua/ui-kit/client'
import type { ScriptView } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'
import styles from './workspace.module.css'

/**
 * @param props - 作品，以及打开原文、方法库和关闭弹窗的操作。
 * @returns 资料与设定弹窗。
 */
export function MaterialsDialog({ view, onOpenSource, onOpenMethod, onClose, t }: {
  readonly view: ScriptView
  readonly onOpenSource: () => void
  readonly onOpenMethod: () => void
  readonly onClose: () => void
  readonly t: TranslateFn
}) {
  const steps = view.method.stages.reduce((count, stage) => count + stage.steps.length, 0)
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
    </Dialog>
  )
}
