/** Full-page capability editor. One debounced write at a time, including while the user keeps typing. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PromptChainKey, PromptLocale, PromptPackage, PromptPackageView } from '@hua/prompt-packs/types'
import { Dialog, PromptModuleList, PromptPreview } from '@hua/ui-kit/client'
import { abilities, ModuleWriter, type ActivationNotice, type ModuleRow, type PromptModulesSettingsActions, type Translate } from './prompt-modules-domain.ts'
import css from './prompts.module.css'

interface EditorProps {
  actions: PromptModulesSettingsActions
  pack: PromptPackage
  activeRev: number
  initialChain: PromptChainKey
  locale: PromptLocale
  t: Translate
  onClose: () => void
}

const groups = ['writingGroup', 'assetGroup', 'styleGroup', 'productionGroup'] as const
const entries = Object.values(abilities)
type Phase = 'saved' | 'saving' | 'activating' | 'failed' | 'invalid' | 'conflict'

/**
 * @param props - Package and first capability selected by the list or the canvas.
 * @returns An editor with a guarded exit and navigation between capabilities.
 */
export function PromptPackageEditor({ actions, pack, activeRev, initialChain, locale, t, onClose }: EditorProps) {
  const [chain, select] = useState(initialChain)
  const [current, setCurrent] = useState(pack)
  const [source, setSource] = useState(pack.id)
  const [view, setView] = useState<PromptPackageView>()
  const [phase, setPhase] = useState<Phase>('saved')
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  const [, , title, description] = entries.find(([key]) => key === chain) ?? abilities.screenplay
  useEffect(() => {
    let live = true
    setFailed(false)
    void actions.readPackage(source, chain, locale).then(next => {
      if (live) { setView(next); setCurrent(next.pack) }
    }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [actions, source, chain, locale, attempt])

  const saved = useCallback((next: PromptPackage) => { setCurrent(next) }, [])
  let hint = t('packInactiveHint')
  if (current.builtin) hint = t('packBuiltInHint')
  else if (current.active) hint = t('packActive')
  else if (pack.builtin) hint = t('packCopyHint')
  return <Dialog size="page" t={t} title={current.builtin ? t('packDefault') : current.name}
    busy={phase === 'saving' || phase === 'activating'} dirty={phase !== 'saved'} onClose={onClose}
    description={hint}>
    <div className={css.editor}>
      <nav aria-label={t('packAbilities')}>
        {groups.map(group => <div key={group}>
          <span>{t(group)}</span>
          {entries.filter(([, family]) => family === group).map(([key, , name]) => <button
            key={key} type="button" disabled={phase !== 'saved'} aria-current={key === chain ? 'page' : undefined}
            onClick={() => { if (key !== chain) { setView(undefined); setSource(current.id); select(key) } }}>{t(name)}</button>)}
        </div>)}
      </nav>
      <section className={css.main} key={chain}>
        <div className={css.intro}><h3>{t(title)}</h3><p>{t(description)}</p></div>
        {view ? <Modules actions={actions} chain={chain} locale={locale} view={view} activeRev={activeRev}
          phase={phase} setPhase={setPhase} saved={saved} t={t} />
          : failed ? <p role="alert">{t('loadError')} <button type="button" onClick={() => { retry(n => n + 1) }}>{t('retry')}</button></p>
            : <p role="status">{t('loading')}</p>}
      </section>
    </div>
  </Dialog>
}

function Modules({ actions, chain, locale, view, activeRev, phase, setPhase, saved, t }: Omit<EditorProps, 'initialChain' | 'onClose' | 'pack'> & {
  chain: PromptChainKey
  view: PromptPackageView
  phase: Phase
  setPhase: (phase: Phase) => void
  saved: (pack: PromptPackage) => void
}) {
  const [writer] = useState(() => new ModuleWriter(actions, view.pack, chain, locale, activeRev, t('packMine')))
  const [rows, setRows] = useState<readonly ModuleRow[]>(() => view.modules.map(item => ({ ...item, id: item.key })))
  const latest = useRef(rows)
  const sequence = useRef(0)
  const [preview, show] = useState(false)
  const [text, setText] = useState<string>()
  const [attempt, retry] = useState(0)
  const pending = useRef(false)
  const [fork, setFork] = useState(false)
  const [notice, setNotice] = useState<ActivationNotice>()

  const keepSelection = useCallback(() => { setNotice(undefined) }, [])
  const confirmActivation = useCallback((activeRev: number | undefined) => {
    if (pending.current) return
    pending.current = true
    setPhase('activating')
    void writer.activateCopy(activeRev).then(result => {
      pending.current = false
      saved(writer.pack)
      setNotice(result === 'saved' ? undefined : result)
      if (rows === latest.current) setPhase('saved')
      else retry(n => n + 1)
    })
  }, [rows, saved, setPhase, writer])

  useEffect(() => {
    if (phase !== 'saving' || pending.current) return
    const timer = setTimeout(() => {
      if (rows.some(row => !row.content.trim() || !row.name.trim() || row.name.trim().length > 160 || row.content.trim().length > 50_000)) {
        setPhase('invalid')
        return
      }
      pending.current = true
      void writer.write(rows, fork).then(result => {
        pending.current = false
        setFork(false)
        if (result === 'conflict') { setPhase('conflict'); return }
        if (result !== 'saved') setNotice(result)
        else if (writer.pack.active || fork) setNotice(undefined)
        saved(writer.pack)
        if (rows === latest.current) setPhase('saved')
        else retry(n => n + 1)
      }, () => {
        pending.current = false
        setPhase('failed')
      })
    }, 400)
    return () => { clearTimeout(timer) }
  }, [rows, writer, phase, setPhase, saved, attempt, fork])

  useEffect(() => {
    if (!preview || phase !== 'saved') return
    let live = true
    void actions.preview(writer.pack.id, chain, locale).then(result => {
      if (live) setText(result.prompt)
    }, () => { if (live) setText('') })
    return () => { live = false }
  }, [actions, chain, locale, phase, preview, writer, attempt])

  const editor = useMemo(() => ({
    limit: 50,
    create: () => ({ id: 'draft-' + String(++sequence.current), name: t('packNewModule'), content: '', isEnabled: true }),
    onChange(next: readonly ModuleRow[]) {
      latest.current = next
      setRows(next)
      setText(undefined)
      if (phase !== 'conflict') setPhase('saving')
    },
  }), [t, phase, setPhase])
  const progress = phase === 'activating' ? t('packActivating') : t('packSaving')
  const pendingText = phase === 'saving' || phase === 'activating' ? progress : t('packFailed')
  function feedback() {
    if (phase === 'saving' || phase === 'activating') return <span className={css.status} role="status">{progress}</span>
    if (phase === 'saved') {
      if (!notice) return <span className={css.status} role="status">{t('packSaved')}</span>
      return <ActivationFeedback notice={notice} t={t} keep={keepSelection} confirm={confirmActivation} />
    }
    return <div role="alert" className={css.error}>
      {t(phase === 'conflict' ? 'packConflict' : phase === 'invalid' ? 'packInvalid' : 'packFailed')}
      {phase !== 'invalid' && <button type="button" onClick={() => {
        setFork(fork || phase === 'conflict')
        setPhase('saving')
      }}>{t(phase === 'conflict' ? 'packFork' : 'retry')}</button>}
    </div>
  }
  return <>
    {feedback()}
    <PromptPreview count={rows.length} preview={preview} onPreview={show} t={t} text={
      phase !== 'saved' ? pendingText
        : text === '' ? <span role="alert">{t('loadError')} <button type="button" onClick={() => { setText(undefined); retry(n => n + 1) }}>{t('retry')}</button></span>
          : text ?? t('loading')
    }>
      <PromptModuleList modules={rows} editor={editor} t={t} />
    </PromptPreview>
  </>
}

function ActivationFeedback({ notice, t, keep, confirm }: {
  notice: ActivationNotice
  t: Translate
  keep: () => void
  confirm: (activeRev: number | undefined) => void
}) {
  if (notice.kind === 'changed') return <div role="alert" className={css.error}>{t('packCopyChanged')}</div>
  if (notice.kind === 'unknown') return <div role="alert" className={css.error}>
    {t('packActivationUnknown')}
    <button type="button" onClick={() => { confirm(undefined) }}>{t('retry')}</button>
  </div>
  const { current, activeRev } = notice
  return <div role="alert" className={css.error}>
    {t('packNotActive').replace('{name}', () => current.builtin ? t('packDefault') : current.name)}
    <button type="button" onClick={keep}>{t('packKeepActive')}</button>
    <button type="button" onClick={() => { confirm(activeRev) }}>{t('packUseCopy')}</button>
  </div>
}
