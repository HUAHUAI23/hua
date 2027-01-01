/** 画布和稿件共用的会话引用条。 */
import css from './topic.module.css'

/**
 * @param props - 引用内容、可选字数及移除操作。
 * @returns 仅作用于所在会话输入框的引用按钮。
 */
export function TopicButton({ label, count, removeLabel, dismiss }: {
  label: string
  count?: string
  removeLabel: string
  dismiss: () => void
}) {
  return <div className={css.topic}>
    <button type="button" onClick={dismiss} aria-label={removeLabel} title={label}>
      <span>{label}</span>{count && <span>{count}</span>}<span aria-hidden="true">×</span>
    </button>
  </div>
}
