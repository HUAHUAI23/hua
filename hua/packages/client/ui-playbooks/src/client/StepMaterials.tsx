/** 创建向导与步骤详情共用的参考选择器，以及步骤的模块列表。 */
import { Fragment, type ReactNode, useCallback, useState } from 'react'
import { IconChevronUpOutlineRegular, IconCloseOutlineRegular, IconLayersOutlineRegular, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Select } from '@hua/ui-kit/client'
import type { ContextRef, MethodModule, StageDefinition, StepDefinition } from '@hua/playbooks/types'
import { participation, timeline } from './authoring.ts'
import type { TranslateFn } from './locales.ts'
import { inputKey } from './methodDraft.ts'
import styles from './playbooks.module.css'

interface PickerProps {
  label: string
  action: string
  search: string
  t: TranslateFn
  children?: ReactNode
  items: readonly { group?: string | undefined; id: string; name: string; checked?: boolean; disabled?: boolean; toggle: () => void }[]
}

function Picker({ label, action, search, items, children, t }: PickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const matches = items.filter(item => item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <>
    <div className={styles.pickerHeading}>
      <span>{label}</span>
      <button type="button" aria-expanded={open} onClick={() => { setQuery(''); setOpen(!open) }}>
        {open ? <IconChevronUpOutlineRegular size={14} /> : <IconPlusOutlineRegular size={14} />}
        {open ? t('finishPicking') : action}
      </button>
    </div>
    {open && <div className={styles.sourceList}>
      {children}
      <input type="search" aria-label={search} placeholder={search} value={query} onChange={e => { setQuery(e.target.value) }}
        onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }} />
      <div>
        {matches.map((item, index) => <Fragment key={item.id}>
          {item.group && item.group !== matches[index - 1]?.group && <h4>{item.group}</h4>}
          {item.checked === undefined
          ? <button type="button" key={item.id} onClick={item.toggle}><IconPlusOutlineRegular size={14} />{item.name}</button>
          : <label key={item.id}><input type="checkbox" disabled={item.disabled} checked={item.checked} onChange={item.toggle} />{item.name}</label>}
        </Fragment>)}
        {!matches.length && <small>{t('noMatches')}</small>}
      </div>
    </div>}
  </>
}

interface ReferencesProps {
  stages: readonly StageDefinition[]
  stage: StageDefinition | undefined
  choices: readonly ContextRef[]
  context: readonly ContextRef[]
  material: (ref: ContextRef) => string | undefined
  requiredId?: string | undefined
  onChange: (context: readonly ContextRef[]) => void
  t: TranslateFn
}

/** @param props - 可用材料、已选参考和创建时必须保留的原稿。 */
export function References({ stages, stage, choices, context, material, requiredId, onChange, t }: ReferencesProps) {
  const locked = (ref: ContextRef) => ref.kind === 'step' && ref.stepId === requiredId
  const remove = (key: string) => { onChange(context.filter(ref => inputKey(ref) !== key)) }
  const items = choices.map(ref => {
    const id = inputKey(ref)
    const checked = context.some(item => inputKey(item) === id)
    const groupIndex = ref.kind === 'step' ? stages.findIndex(item => item.id === ref.stageId) : -1
    const group = groupIndex < 0 ? undefined : `${groupIndex + 1} · ${stages[groupIndex]?.title}`
    return { id, group, name: material(ref) ?? t('brokenRef'), checked, disabled: locked(ref),
      toggle: () => { if (checked) remove(id); else onChange([...context, ref]) } }
  })
  return <section className={styles.materials} aria-label={t('inputMaterial')}>
    <Picker label={t('inputMaterial')} action={t('addMaterial')} search={t('searchReferences')} items={items} t={t}>
      <div className={styles.choices}>
        <button type="button" onClick={() => {
          const prior = timeline(stages, stage, choices)
          onChange(prior.some(locked) ? prior : [...prior, ...context.filter(locked)])
        }}>{t('selectPreceding')}</button>
        <button type="button" onClick={() => { onChange(context.filter(locked)) }}>{t(requiredId ? 'sourceOnly' : 'clearSelection')}</button>
      </div>
    </Picker>
    <div className={styles.chips}>
      {!context.length && <small>{t('noReferences')}</small>}
      {context.map((ref, index) => {
        const key = inputKey(ref)
        const invalid = !items.some(item => item.id === key)
        const name = invalid ? t('brokenRef') : material(ref) ?? t('brokenRef')
        const label = t('removeMaterial') + ' · ' + name
        const forward = ref.kind === 'follows_delivery'
        const reverse = ref.kind === 'continuity' && ref.stageId !== undefined
        return <span key={key}>
          <span title={name}>{name}</span>
          {!invalid && (forward || reverse) && <EpisodeRange {...{ context, index, onChange, t }} source={ref} />}
          {!locked(ref) && <button type="button" aria-invalid={invalid} title={label} aria-label={label}
            onClick={() => { remove(key) }}><IconCloseOutlineRegular size={13} /></button>}
        </span>
      })}
    </div>
  </section>
}

interface RangeProps extends Pick<ReferencesProps, 'context' | 'onChange' | 't'> {
  index: number
  source: Extract<ContextRef, { kind: 'follows_delivery' | 'continuity' }>
}

function EpisodeRange({ context, index, source, onChange, t }: RangeProps) {
  const forward = source.kind === 'follows_delivery'
  const choose = useCallback((value: string) => {
    const ref = source.kind === 'follows_delivery' ? { ...source, after: Number(value) } : { ...source, count: Number(value) }
    onChange(context.with(index, ref))
  }, [context, index, source, onChange])
  const options = Array.from({ length: 6 }, (_, n) => ({
    value: String(n), label: n ? `${t(forward ? 'followingEpisodes' : 'priorEpisodes')} (${n})` : t('sameEpisode'),
  }))
  return <Select aria-label={t('episodeRange')} value={String(forward ? source.after ?? 0 : source.count)}
    options={forward ? options : options.slice(1)} onChange={choose} />
}

interface ModuleProps {
  step: StepDefinition
  modules: readonly MethodModule[]
  change?: (fields: Partial<StepDefinition>) => void
  t: TranslateFn
}

/** @param props - 方法内的模块与本步参与方式。 */
export function StepModules({ step, modules, change, t }: ModuleProps) {
  const [opened, setOpened] = useState<string>()
  const selected = [...step.modules ?? [], ...step.mayActivate ?? []]
  const items = modules.filter(item => !selected.includes(item.key)).map(item => ({
    name: item.name, id: item.key, toggle: () => { change?.(participation(step, item.key, 'modules')) },
  }))
  return <section className={styles.materials} aria-label={t('stepModules')}>
    {change ? <Picker label={t('stepModules')} action={t('moduleChoice')} search={t('searchModules')} items={items} t={t} />
      : <h3>{t('stepModules')}</h3>}
    {!selected.length ? <small>{t('emptyModules')}</small> : <div className={styles.moduleRows}>
      {selected.map(key => {
        const item = modules.find(module => module.key === key)
        const name = item?.name ?? t('brokenRef')
        const label = t('removeModule') + ' · ' + name
        return <div key={key}>
          <div className={styles.moduleLine}>
            <IconLayersOutlineRegular size={14} />
            <button type="button" aria-expanded={opened === key} disabled={!item} title={name}
              onClick={() => { setOpened(opened === key ? undefined : key) }}>{name}</button>
            {change ? <>
              <div className={styles.segment}>
                {(['modules', 'mayActivate'] as const).map(mode => <button type="button" key={mode}
                  aria-pressed={!!step[mode]?.includes(key)} onClick={() => { change(participation(step, key, mode)) }}>
                  {t(mode === 'modules' ? 'fixedModule' : 'optionalModule')}
                </button>)}
              </div>
              <button type="button" aria-label={label} title={label}
                onClick={() => { change(participation(step, key, 'off')) }}><IconCloseOutlineRegular size={14} /></button>
            </> : <small>{t(!item?.isEnabled ? 'kitModuleOff' : step.modules?.includes(key) ? 'fixedModule' : 'optionalModule')}</small>}
          </div>
          {opened === key && <p>{item?.body}</p>}
        </div>
      })}
    </div>}
  </section>
}
