/** 方法共享模块库与引用保护。 */
import { useState } from 'react'
import {
  IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular, IconChevronUpOutlineRegular,
  IconEyeOffOutlineRegular, IconEyeOutlineRegular, IconLayersOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { uuidv7 } from '@hua/ids'
import type { MethodDefinition, MethodModule } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

/** @param props - 步骤编辑器管理引用，模块库只修改当前方法的共享模块。 */
export function MethodModules({ method, t, onChange, selected, onSelect }: {
  method: Pick<MethodDefinition, 'stages' | 'modules'>
  t: TranslateFn
  onChange?: (modules: readonly MethodModule[]) => void
  selected: string | undefined
  onSelect: (key?: string) => void
}) {
  const [blocked, setBlocked] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'allModules' | 'usedModules' | 'unusedModules'>('allModules')
  const modules = method.modules ?? []
  const uses = (key: string) => method.stages.flatMap(stage => stage.steps.flatMap(step => {
    const fixed = step.modules?.includes(key)
    if (!fixed && !step.mayActivate?.includes(key)) return []
    return [(stage.title || t('stageTitle')) + ' / ' + (step.title || t('stepTitle')) + ' · ' + t(fixed ? 'fixedModule' : 'optionalModule')]
  })).join(' · ')
  const item = modules.find(entry => entry.key === selected)
  if (item) {
    const index = modules.indexOf(item)
    const references = uses(item.key)
    const patch = (change: Partial<MethodModule>) => onChange?.(modules.map(entry => entry === item ? { ...item, ...change } : entry))
    function move(to: number) {
      const next = modules.slice()
      next.splice(to, 0, ...next.splice(index, 1))
      onChange?.(next)
    }
    return <div className={styles.modulePanel}>
      <div className={styles.pickerHeading}>
        <div className={styles.actions}>
          <button type="button" onClick={() => { onSelect() }}>
            <IconChevronLeftOutlineRegular size={16} />{t('backModules')}
          </button>
        </div>
        {onChange && <div className={styles.actions}>
          <button type="button" role="switch" aria-label={t('kitModuleEnabled')} aria-checked={item.isEnabled}
            title={t(item.isEnabled ? 'disableModule' : 'kitModuleEnabled')} onClick={() => patch({ isEnabled: !item.isEnabled })}>
            {item.isEnabled ? <IconEyeOutlineRegular size={16} /> : <IconEyeOffOutlineRegular size={16} />}
            {t(item.isEnabled ? 'moduleOn' : 'kitModuleOff')}
          </button>
          <button type="button" aria-label={t('moveUp')} title={t('moveUp')} disabled={!index}
            onClick={() => { move(index - 1) }}><IconChevronUpOutlineRegular size={16} /></button>
          <button type="button" aria-label={t('moveDown')} title={t('moveDown')} disabled={index === modules.length - 1}
            onClick={() => { move(index + 1) }}><IconChevronDownOutlineRegular size={16} /></button>
          <button type="button" aria-label={t('kitDeleteModule')} title={t('kitDeleteModule')} onClick={() => {
            if (references) {
              setBlocked(true)
              return
            }
            onChange(modules.filter(entry => entry !== item))
            onSelect()
          }}><IconTrashOutlineRegular size={16} /></button>
        </div>}
      </div>
      {blocked && references && <div role="alert" className={styles.moduleWarning}>
        {formatMessage(t('moduleInUse'), { name: item.name, steps: references })}
        <button type="button" onClick={() => { setBlocked(false) }}>{t('closeWarning')}</button>
      </div>}
      <input className={styles.moduleTitle} readOnly={!onChange} aria-label={t('kitModuleName')} placeholder={t('kitModuleName')} maxLength={200}
        value={item.name} onChange={e => patch({ name: e.target.value })} />
      <p>{references || t('unusedModule')}</p>
      <label>{t('kitModuleContent')}
        <textarea readOnly={!onChange} rows={16} maxLength={100000} value={item.body}
          onChange={e => patch({ body: e.target.value })} />
      </label>
      <label>{t('conditions')}
        <textarea readOnly={!onChange} rows={4} value={item.activateWhen.join('\n')}
          onChange={e => patch({ activateWhen: e.target.value ? e.target.value.split('\n') : [] })} />
      </label>
    </div>
  }

  const needle = query.trim().toLowerCase()
  const visible = modules.flatMap(entry => {
    if (!entry.name.toLowerCase().includes(needle) && !entry.key.toLowerCase().includes(needle)) return []
    const references = uses(entry.key)
    if (filter !== 'allModules' && Boolean(references) !== (filter === 'usedModules')) return []
    return [{ entry, references: references || t('unusedModule') }]
  })
  return <div className={styles.modulePanel}>
    {onChange && <>
      <div className={styles.stepHeading}>
        <h3>{t('moduleEditor')}</h3>
        <button type="button" disabled={modules.length >= 100} onClick={() => {
          const key = uuidv7()
          onChange([...modules, { key, name: t('newModule'), body: '', isEnabled: true, version: 1, activateWhen: [] }])
          setQuery('')
          setFilter('allModules')
          onSelect(key)
        }}><IconPlusOutlineRegular size={16} />{t('kitAddModule')}</button>
      </div>
      <p>{t('sharedModules')}</p>
    </>}
    <div className={styles.moduleSearch}>
      <input type="search" aria-label={t('searchModules')} placeholder={t('searchModules')} value={query}
        onChange={e => { setQuery(e.target.value) }} />
      <div className={styles.segment} role="group" aria-label={t('moduleUsage')}>
        {(['allModules', 'usedModules', 'unusedModules'] as const).map(option =>
          <button type="button" key={option} aria-pressed={filter === option}
            onClick={() => { setFilter(option) }}>{t(option)}</button>)}
      </div>
    </div>
    {visible.length ? <div className={styles.moduleLibraryRows}>
      {visible.map(({ entry, references }) => {
        return <button type="button" aria-label={[entry.name || t('kitModuleName'), references, t(entry.isEnabled ? 'moduleOn' : 'kitModuleOff')].join(' ')}
          data-module={entry.key} key={entry.key} onClick={() => { setBlocked(false); onSelect(entry.key) }}>
          <IconLayersOutlineRegular size={16} />
          <span><span>{entry.name || t('kitModuleName')}</span><small title={references}>{references}</small></span>
          <small>{t(entry.isEnabled ? 'moduleOn' : 'kitModuleOff')}</small>
        </button>
      })}
    </div> : <p>{t('noMatches')}</p>}
  </div>
}
