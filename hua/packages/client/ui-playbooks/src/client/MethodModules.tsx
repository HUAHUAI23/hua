/** 方法共享模块库与步骤引用。交互取自 mina StepModuleList 和 PromptPreviewDialog。 */
import { useState } from 'react'
import { uuidv7 } from '@hua/ids'
import { previewStep, type MethodDefinition, type MethodModule, type StepDefinition } from '@hua/playbooks/types'
import { PromptModuleList, PromptPreview } from '@hua/ui-kit/client'
import { formatMessage, type TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

function participation(step: StepDefinition, key: string) {
  if (step.modules?.includes(key)) return 'always'
  if (step.mayActivate?.includes(key)) return 'optional'
  return 'off'
}

function card({ key, body, name, isEnabled, version, activateWhen }: MethodModule) {
  return { id: key, content: body, name, isEnabled, version, activateWhen }
}

/** @param props - 详情只读，编辑时通过 onChange 交回完整草稿。 */
export function MethodModules({ method, t, onChange }: {
  method: MethodDefinition
  t: TranslateFn
  onChange?: (draft: MethodDefinition) => void
}) {
  const [preview, setPreview] = useState(false)
  const [selected, setSelected] = useState<string>()
  const [blocked, setBlocked] = useState<string>()
  const positions = method.stages.flatMap(stage => stage.steps.map(step => ({
    stage, step, label: [stage.title || t('stageTitle'), step.title || t('stepTitle')].join(' / '),
  })))
  const current = positions.find(item => item.step.id === selected) ?? positions[0]
  const modules = method.modules ?? []
  const uses = (key: string) => positions.filter(item => participation(item.step, key) !== 'off')
  const references = blocked ? uses(blocked) : []
  const byKey = new Map(modules.map(item => [item.key, item]))
  const attached = [...current?.step.modules ?? [], ...current?.step.mayActivate ?? []]
  const available = modules.filter(item => !attached.includes(item.key))

  function assign(key: string, mode: string, library = modules) {
    if (!current || !key) return
    const update = (keys: readonly string[] = [], include: boolean) =>
      include ? [...keys, key] : keys.filter(item => item !== key)
    const next = { ...current.step,
      modules: update(current.step.modules, mode === 'always'),
      mayActivate: update(current.step.mayActivate, mode === 'optional'),
    }
    onChange?.({ ...method, formatVersion: 2, modules: library,
      stages: method.stages.map(stage => stage !== current.stage ? stage : {
        ...stage, steps: stage.steps.map(step => step === current.step ? next : step),
      }),
    })
  }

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
    const added = library.find(item => !byKey.has(item.key))
    if (added && current) assign(added.key, 'always', library)
    else onChange?.({ ...method, formatVersion: 2, modules: library })
  }

  const editor = {
    limit: 100, onChange: edit,
    create: () => card({ key: uuidv7(), name: t('newModule'), body: '', isEnabled: true, version: 1, activateWhen: [] }),
  }
  return <div className={styles.modulePanel}>
    {current && <label>{t('moduleStep')}
      <select value={current.step.id} onChange={e => { setSelected(e.target.value) }}>
        {positions.map(item => <option key={item.step.id} value={item.step.id}>{item.label}</option>)}
      </select>
    </label>}
    <PromptPreview t={t} count={modules.length} preview={preview} onPreview={setPreview}
      text={preview && current ? previewStep(method, current.stage, current.step) : t('addStep')}>
      {current && onChange && <>
        {attached.map(key => {
          const item = byKey.get(key)
          if (!item) return null
          const mode = participation(current.step, key)
          return <div key={key} className={styles.moduleUse}>
            <label>{item.name}{!item.isEnabled && ' · ' + t('kitModuleOff')}
              <select value={mode} onChange={e => { assign(key, e.target.value) }}>
                <option value="always">{t('alwaysUse')}</option>
                <option value="optional">{t('onDemand')}</option>
                <option value="off">{t('detachModule')}</option>
              </select>
            </label>
            {mode === 'optional' && <label>{t('conditions')}
              <textarea value={item.activateWhen.join('\n')} onChange={e => {
                const activateWhen = e.target.value ? e.target.value.split('\n') : []
                onChange({ ...method, modules: modules.map(other => other === item
                  ? { ...item, activateWhen } : other) })
              }} />
            </label>}
          </div>
        })}
        {!!available.length && <select aria-label={t('attachModule')} value="" onChange={e => { assign(e.target.value, 'always') }}>
          <option value="" disabled>{t('attachModule')}</option>
          {available.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
        </select>}
        <p>{t('sharedModules')}</p>
      </>}
      {!!references.length && <div role="alert" className={styles.moduleWarning}>
        {formatMessage(t('moduleInUse'), { name: byKey.get(blocked ?? '')?.name ?? '', steps: references.map(item => item.label).join(' · ') })}
        <button type="button" onClick={() => { setBlocked(undefined) }}>{t('closeWarning')}</button>
      </div>}
      <PromptModuleList modules={modules.map(card)} t={t} {...(onChange && { editor })} />
    </PromptPreview>
  </div>
}
