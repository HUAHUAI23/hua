/** 展开步骤后编辑参考、成果与模块的使用方式。 */
import type { ContextRef, MethodModule, StepDefinition } from '@hua/playbooks/types'
import { participation } from './authoring.ts'
import type { TranslateFn } from './locales.ts'
import { inputKey } from './methodDraft.ts'
import styles from './playbooks.module.css'

interface Props {
  step: StepDefinition
  choices: readonly ContextRef[]
  material: (ref: ContextRef) => string | undefined
  modules: readonly MethodModule[]
  result?: { name: string; setName: (name: string) => void } | undefined
  wrongOrder: boolean
  change: (fields: Partial<StepDefinition>) => void
  t: TranslateFn
}

/** @param props - 本步可读的稿件及同一方法内的模块。 */
export function StepFields({ step, choices, material, modules, result, wrongOrder, change, t }: Props) {
  const selected = [...step.modules ?? [], ...step.mayActivate ?? []]
  const available = modules.filter(item => !selected.includes(item.key))
  const unused = choices.filter(option => !step.context.some(ref => inputKey(ref) === inputKey(option)))
  return <div className={styles.stepFields}>
    <div className={styles.editRow}>
      <label>{t('stepTitle')}<input required pattern=".*\S.*" value={step.title} onChange={e => { change({ title: e.target.value }) }} /></label>
      {result && <label>{t('resultTitle')}<input value={result.name} maxLength={200} placeholder={step.title}
        onChange={e => { result.setName(e.target.value) }} /></label>}
      <label>{t('stepScope')}
        <select aria-invalid={wrongOrder} value={step.scope} onChange={e => { change({ scope: e.target.value === 'series' ? 'series' : 'episode' }) }}>
          <option value="series">{t('series')}</option><option value="episode">{t('episode')}</option>
        </select>
      </label>
      <label>{t('confirmation')}<select value={step.checkpoint ?? 'required'} onChange={e => {
        change({ checkpoint: e.target.value === 'required' ? 'required' : 'auto_if_ready' })
      }}>
        <option value="required">{t('manualConfirm')}</option><option value="auto_if_ready">{t('autoConfirm')}</option>
      </select></label>
    </div>
    {wrongOrder && <span className={styles.errorAlert}>{t('scopeOrder')}</span>}
    <label>{t('instruction')}<textarea rows={4} required aria-invalid={!step.instruction.trim()} value={step.instruction}
      onChange={e => { change({ instruction: e.target.value }) }} /></label>
    {step.context.map((ref, k) => {
      const key = inputKey(ref)
      const invalid = !choices.some(option => inputKey(option) === key)
      return <div key={k} className={styles.editRow}>
        <label>{t('inputMaterial')}
          <select value={key} aria-invalid={invalid} onChange={e => {
            const value = choices.find(option => inputKey(option) === e.target.value)
            if (value) change({ context: step.context.with(k, value) })
          }}>
            {invalid && <option value={key} disabled>{t('brokenRef')}</option>}
            {choices.map(option => <option key={inputKey(option)} value={inputKey(option)}
              disabled={key !== inputKey(option) && !unused.includes(option)}>{material(option)}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => { change({ context: step.context.toSpliced(k, 1) }) }}>{t('removeMaterial')}</button>
      </div>
    })}
    <button type="button" disabled={!unused.length} onClick={() => {
      if (unused[0]) change({ context: [...step.context, unused[0]] })
    }}>{t('addMaterial')}</button>
    {selected.map(key => <div key={key} className={styles.editRow}>
      <label>{modules.find(item => item.key === key)?.name}
        <select value={step.modules?.includes(key) ? 'modules' : 'mayActivate'} onChange={event => {
          change(participation(step, key, event.target.value === 'modules' ? 'modules' : 'mayActivate'))
        }}>
          <option value="modules">{t('fixedModule')}</option><option value="mayActivate">{t('optionalModule')}</option>
        </select>
      </label>
      <button type="button" onClick={() => { change(participation(step, key, 'off')) }}>{t('removeModule')}</button>
    </div>)}
    {!!available.length && <select aria-label={t('moduleChoice')} value="" onChange={event => {
      change(participation(step, event.target.value, 'modules'))
    }}>
      <option disabled value="">{t('moduleChoice')}</option>
      {available.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
    </select>}
  </div>
}
