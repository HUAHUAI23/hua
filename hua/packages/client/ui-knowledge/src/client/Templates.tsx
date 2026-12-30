/** 全工作区的模板目录。只在明确保存时写入，切换或离开前保护未保存内容。 */
import { useEffect, useRef, useState } from 'react'
import type { PromptPreset, PromptPresetInput } from '@hua/prompt-presets/types'
import { IconListPenOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, EmptyState } from '@hua/ui-kit/client'
import css from './knowledge.module.css'
import styles from './templates.module.css'
import { TemplateBody } from './TemplateBody.tsx'
import { errorCode, type KnowledgeActions, type KnowledgeTranslate } from './types.ts'
import { useHandler } from './useHandler.ts'

interface Props {
  readonly actions: KnowledgeActions
  readonly t: KnowledgeTranslate
  readonly guard: { current: (go: () => void) => void }
}

function fields({ name, category, template }: PromptPresetInput): PromptPresetInput {
  return { name, category, template }
}

/** 资料与模板共用离开页面的拦截器，模板只在页内确认。 */
export function Templates({ actions, t, guard }: Props) {
  const api = actions.templates
  const [items, setItems] = useState<readonly PromptPreset[]>()
  const [query, setQuery] = useState('')
  const [current, setCurrent] = useState<PromptPreset>()
  const [draft, setDraft] = useState<PromptPresetInput>()
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [leave, setLeave] = useState<() => void>()
  const [busy, setBusy] = useState(false)
  const revision = useRef(0)
  const [editorKey, setEditorKey] = useState(0)
  const dirty = draft && (current ? draft.name !== current.name || draft.category !== current.category || draft.template !== current.template
    : Boolean(draft.name || draft.template || draft.category !== t('general')))
  const reset = (item?: PromptPreset) => {
    setCurrent(item)
    setDraft(item && fields(item))
    setEditorKey(key => key + 1)
    setConfirm(false)
    setError('')
    setLeave(undefined)
  }
  const load = useHandler(() => {
    const key = ++revision.current
    setError('')
    void api.list().then(result => {
      if (key !== revision.current) return
      setItems(result)
      reset(result.find(item => item.id === current?.id) ?? result[0])
    }, () => {
      if (key === revision.current) setError(t('loadFailed'))
    })
  })
  useEffect(() => {
    load()
    return () => { revision.current++ }
  }, [load])
  const guardChange = useHandler((go: () => void) => {
    if (busy) return
    setConfirm(false)
    if (dirty) setLeave(() => go)
    else go()
  })
  useEffect(() => {
    guard.current = guardChange
    const release = actions.deferLeave(guardChange)
    return () => {
      release()
      guard.current = go => { go() }
    }
  }, [actions, guard, guardChange])
  const mine = current && !current.builtin && current.id.startsWith('builtin:')
  const matched = (items ?? []).filter(item => [item.name, item.category, item.template].some(value => value.toLowerCase().includes(query.trim().toLowerCase())))
  const change = (patch: Partial<PromptPresetInput>) => {
    if (draft) setDraft({ ...draft, ...patch })
    setError('')
    setConfirm(false)
  }
  async function save(copy = false) {
    if (busy || !draft || !items) return
    if (!draft.name.trim() || !draft.category.trim() || !draft.template.trim()) {
      setError(t('templateRequired'))
      return
    }
    setBusy(true)
    try {
      const saved = current && !copy
        ? await api.update(current.id, draft, fields(current))
        : await api.create(copy ? { ...draft, name: t('duplicateName', { name: draft.name.slice(0, 118) }) } : draft)
      setItems([saved, ...items.filter(entry => entry.id !== saved.id)])
      setQuery('')
      reset(saved)
      leave?.()
    } catch (reason) {
      setError(t(errorCode(reason) === 'HUA_PROMPT_PRESET_INVALID' ? 'invalidTemplate' : 'templateConflict'))
    } finally {
      setBusy(false)
    }
  }
  async function remove() {
    if (busy || !current) return
    setBusy(true)
    try {
      await api.delete(current.id, fields(current))
      reset()
      setItems(undefined)
      load()
    } catch {
      setError(t('templateConflict'))
    } finally {
      setBusy(false)
    }
  }
  const newTemplate = useHandler(() => {
    guardChange(() => {
      reset()
      setQuery('')
      setDraft({ name: '', category: t('general'), template: '' })
    })
  })
  const duplicate = useHandler(() => { void save(true) })
  const saveDraft = useHandler(() => { void save() })
  const showConfirm = useHandler(() => { setConfirm(true) })
  const cancel = useHandler(() => { setLeave(undefined); setConfirm(false) })
  const proceed = useHandler(() => {
    if (leave) { reset(current); leave() }
    else void remove()
  })
  const changeTemplate = useHandler((template: string) => { change({ template }) })
  if (!items) return <div className={css.blank}>{error
    ? <><p role="alert">{error}</p><Button onClick={load}>{t('retry')}</Button></>
    : <span role="status">{t('loading')}</span>}</div>

  const removeLabel = t(mine ? 'restoreTemplate' : 'remove')
  return <div className={css.columns}>
    <aside>
      <div className={css.tools}>
        <input type="search" aria-label={t('templateSearch')} placeholder={t('templateSearch')} value={query}
          onChange={event => { setQuery(event.target.value) }} />
        <Button disabled={busy} onClick={newTemplate}>{t('newTemplate')}</Button>
      </div>
      <div className={css.list}>
        {matched.length === 0 ? <p className={css.note}>{t('emptyTemplates')}</p> : [false, true].map(builtin => {
          const group = matched.filter(item => item.builtin === builtin)
          return <section key={String(builtin)}>
            <h2 className={styles.group}>{t(builtin ? 'builtIn' : 'myTemplates')}</h2>
            {!group.length && <p className={css.note}>{t('emptyGroup')}</p>}
            {group.map(item => <button type="button" key={item.id} className={styles.row}
              aria-pressed={item.id === current?.id} title={item.name + ' · ' + item.category}
              disabled={busy} onClick={() => {
                if (item.id === current?.id) cancel()
                else guardChange(() => { reset(item) })
              }}>
              <span>{item.name}</span><small>{item.category}</small>
            </button>)}
          </section>
        })}
      </div>
      <p className={styles.hint}>{t('templatesHint')}</p>
    </aside>
    {!draft || (!dirty && query && !matched.length) ? query
      ? <EmptyState icon={<IconSearchOutlineRegular />} title={t('emptyTemplates')} description={t('templateSearchHint')} />
      : <EmptyState icon={<IconListPenOutlineRegular />} title={t('templatesEmpty')} description={t('templatesEmptyHint')} />
      : <section className={styles.editor}>
      <div className={styles.bar}>
        <h2>{t(current?.builtin ? 'builtIn' : mine ? 'myVersion' : current ? 'myTemplates' : 'newTemplate')}</h2>
        <div className={styles.actions}>
          {current && <Button variant="ghost" disabled={busy} onClick={duplicate}>{t('duplicate')}</Button>}
          {current && !current.builtin && <Button variant="ghost" disabled={busy || dirty} onClick={showConfirm}>{removeLabel}</Button>}
          <Button variant="primary" disabled={busy || !dirty} onClick={saveDraft}>{t(current?.builtin ? 'saveVersion' : 'save')}</Button>
        </div>
      </div>
      {error && <div role="alert">{error}</div>}
      {(leave || confirm) && <div className={styles.bar} role="status">
        <span>{t(leave ? 'leaveTitle' : mine ? 'restoreConfirm' : 'deleteConfirm')}</span>
        <div className={styles.actions}>
          <Button onClick={cancel}>{t('cancelTemplate')}</Button>
          <Button variant="danger" disabled={busy} onClick={proceed}>{leave ? t('leaveDrop') : removeLabel}</Button>
        </div>
      </div>}
      <div className={styles.metadata}>
        <label>{t('name')}<input maxLength={128} disabled={busy} value={draft.name} onChange={event => { change({ name: event.target.value }) }} /></label>
        <label>{t('category')}<input maxLength={64} disabled={busy} value={draft.category} onChange={event => { change({ category: event.target.value }) }} /></label>
      </div>
      <TemplateBody key={editorKey} t={t} initial={current?.template ?? ''} disabled={busy} change={changeTemplate} />
    </section>}
  </div>
}
