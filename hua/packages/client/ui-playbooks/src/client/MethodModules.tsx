/** 方法共享模块库与引用保护。 */
import { useState } from 'react'
import { uuidv7 } from '@hua/ids'
import type { MethodDefinition, MethodModule } from '@hua/playbooks/types'
import { PromptModuleList } from '@hua/ui-kit/client'
import { formatMessage, type TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

function card({ key, body, name, isEnabled, version, activateWhen }: MethodModule) {
  return { id: key, content: body, name, isEnabled, version, activateWhen }
}

/** @param props - 只回传模块列表，步骤引用由步骤编辑器管理。 */
export function MethodModules({ method, t, onChange }: {
  method: Pick<MethodDefinition, 'stages' | 'modules'>
  t: TranslateFn
  onChange: (modules: readonly MethodModule[]) => void
}) {
  const [blocked, setBlocked] = useState<string>()
  const positions = method.stages.flatMap(stage => stage.steps.map(step => ({
    step, label: [stage.title || t('stageTitle'), step.title || t('stepTitle')].join(' / '),
  })))
  const modules = method.modules ?? []
  const uses = (key: string) => positions.filter(item => item.step.modules?.includes(key) || item.step.mayActivate?.includes(key))
  const references = blocked ? uses(blocked) : []
  const byKey = new Map(modules.map(item => [item.key, item]))
  const optional = modules.filter(item => positions.some(({ step }) => step.mayActivate?.includes(item.key)))

  function edit(items: readonly ReturnType<typeof card>[]) {
    const removed = modules.find(module => !items.some(item => item.id === module.key))
    if (removed && uses(removed.key).length) {
      setBlocked(removed.key)
      return
    }
    setBlocked(undefined)
    const library = items.map(({ id, content, name, isEnabled, version, activateWhen }) => {
      return { key: id, body: content, name, isEnabled, version, activateWhen }
    })
    onChange(library)
  }

  const editor = {
    limit: 100, onChange: edit,
    create: () => card({ key: uuidv7(), name: t('newModule'), body: '', isEnabled: true, version: 1, activateWhen: [] }),
  }
  return <div className={styles.modulePanel}>
    <h3>{t('moduleEditor')}</h3>
    <p>{t('sharedModules')}</p>
    {!!optional.length && <details className={styles.settings}>
      <summary>{t('conditions')}</summary>
      {optional.map(item => <label key={item.key}>{item.name}
        <textarea value={item.activateWhen.join('\n')} onChange={e => {
          const activateWhen = e.target.value ? e.target.value.split('\n') : []
          onChange(modules.map(other => other === item ? { ...item, activateWhen } : other))
        }} />
      </label>)}
    </details>}
    {!!references.length && <div role="alert" className={styles.moduleWarning}>
      {formatMessage(t('moduleInUse'), { name: byKey.get(blocked ?? '')?.name ?? '', steps: references.map(item => item.label).join(' · ') })}
      <button type="button" onClick={() => { setBlocked(undefined) }}>{t('closeWarning')}</button>
    </div>}
    <PromptModuleList modules={modules.map(card)} t={t} editor={editor} />
  </div>
}
