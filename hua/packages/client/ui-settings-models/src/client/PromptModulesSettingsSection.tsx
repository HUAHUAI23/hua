/** Prompt package library, also reachable at a specific capability from a canvas conversation. */
import { type ChangeEvent, type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { IconEllipsisOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PromptCatalog, PromptChainKey, PromptLocale, PromptPackage } from '@hua/prompt-packs/types'
import { Button, ConfirmDeleteDialog, Dialog, Field, FormDialog, LibraryCard, TextArea, TextInput } from '@hua/ui-kit/client'
import type { PriceFocus } from './price-focus.ts'
import { abilities, type PromptFocus, type PromptModulesSettingsActions, type Translate } from './prompt-modules-domain.ts'
import { PromptPackageEditor } from './PromptPackageEditor.tsx'
import { PromptPackageGeometry } from './PromptPackageGeometry.tsx'
import css from './prompts.module.css'

export type { PromptModulesSettingsActions } from './prompt-modules-domain.ts'

/** Package library rendered inside canvas settings or from a result card. */
export interface PromptModulesSettingsSectionProps {
  readonly actions: PromptModulesSettingsActions
  readonly t: Translate
  readonly locale: PromptLocale
  readonly focus?: PriceFocus<PromptFocus>
  /** Wrap only the library in its host dialog. Editors and forms own their own dialog. */
  readonly renderLibrary?: (library: ReactNode) => ReactNode
}

type Form = { kind: 'new' } | { kind: 'rename' | 'delete' | 'copy' | 'restore'; pack: PromptPackage }
type Target = { pack: PromptPackage; chain: PromptChainKey; locale: PromptLocale }

function download(name: string, content: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([content], { type: 'application/json' }))
  link.download = name + '.json'
  link.click()
  setTimeout(() => { URL.revokeObjectURL(link.href) }, 1000)
}

/**
 * @param props - Remote actions, locale and pending navigation request.
 * @returns Package cards or the full-window module editor.
 */
export function PromptModulesSettingsSection({ actions, t, locale, focus, renderLibrary }: PromptModulesSettingsSectionProps) {
  const pending = useRef(focus?.getSnapshot())
  const [catalog, setCatalog] = useState<PromptCatalog>()
  const [target, setTarget] = useState<Target>()
  const [form, setForm] = useState<Form>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [revision, refresh] = useState(0)
  const file = useRef<HTMLInputElement>(null)
  const builtin = catalog?.packages.find(pack => pack.builtin)

  useEffect(() => {
    let live = true
    void actions.catalog().then(next => {
      if (!live) return
      setCatalog(next)
      const active = next.packages.find(pack => pack.active)
      const requested = pending.current
      if (requested && active) {
        setTarget({ pack: active, chain: abilities[requested.ability][0], locale: requested.locale })
        pending.current = undefined
      }
    }, () => { if (live) setError(t('loadError')) })
    return () => { live = false }
  }, [actions, revision, t])

  const reload = useCallback(() => {
    setTarget(undefined)
    setError(undefined)
    setCatalog(undefined)
    refresh(n => n + 1)
  }, [])
  const openForm = useCallback((next: Form) => { setError(undefined); setForm(next) }, [])
  const create = useCallback(() => { openForm({ kind: 'new' }) }, [openForm])
  const pick = useCallback(() => { file.current?.click() }, [])
  const close = useCallback(() => { setForm(undefined); setError(undefined) }, [])
  const run = useCallback(async (task: () => Promise<void>, importing = false) => {
    setBusy(true)
    setError(undefined)
    try {
      await task()
      setForm(undefined)
      reload()
    } catch {
      setError(t(importing ? 'packImportError' : 'packError'))
    } finally {
      setBusy(false)
    }
  }, [reload, t])
  const activate = useCallback((pack: PromptPackage) => {
    if (catalog) void run(async () => { await actions.activatePackage(pack.id, pack.rev, catalog.activeRev) })
  }, [actions, catalog, run])
  const open = useCallback((pack: PromptPackage) => { setTarget({ pack, chain: 'writing.screenplay', locale }) }, [locale])
  const exportFile = useCallback((pack: PromptPackage) => {
    void run(async () => { download(pack.name, await actions.exportPackage(pack.id)) })
  }, [actions, run])
  const submit = useCallback((name: string, description: string) => {
    if (!form || !catalog) return
    void run(async () => {
      switch (form.kind) {
        case 'new': await actions.createPackage({ name, description }); break
        case 'copy': await actions.copyPackage(form.pack.id, name, form.pack.rev); break
        case 'delete': await actions.deletePackage(form.pack.id, form.pack.rev); break
        case 'restore': await actions.activatePackage(form.pack.id, form.pack.rev, catalog.activeRev); break
        case 'rename': {
          const result = await actions.updatePackage(form.pack.id, { name, description }, form.pack.rev)
          if (result.status === 'conflict') throw new Error('Package changed')
          break
        }
      }
    })
  }, [actions, catalog, form, run])
  const restore = useCallback(() => { if (builtin) openForm({ kind: 'restore', pack: builtin }) }, [builtin, openForm])

  if (target && catalog) return <PromptPackageEditor actions={actions} pack={target.pack} activeRev={catalog.activeRev}
    initialChain={target.chain} locale={target.locale} t={t} onClose={reload} />
  if (form) return <PackageForm form={form} t={t} busy={busy} error={error} onClose={close} submit={submit} />
  const library = <section className={css.library}>
    <header>
      <p>{t('promptsSubtitle')}</p>
      {builtin && !builtin.active && <Button disabled={busy} onClick={restore}>{t('packRestore')}</Button>}
      <Button disabled={busy} onClick={pick}>{t('packImport')}</Button>
      <Button disabled={busy} onClick={create} variant="primary">{t('packCreate')}</Button>
      <input hidden ref={file} type="file" accept=".json,application/json" onChange={event => {
        const selected = event.target.files?.[0]
        event.target.value = ''
        if (selected) void run(async () => { await actions.importPackage(await selected.text()) }, true)
      }} />
    </header>
    {error && <div role="alert" className={css.error}>{error}<Button onClick={reload}>{t('refresh')}</Button></div>}
    {!catalog && !error && <p role="status">{t('loading')}</p>}
    {catalog && <div className={css.grid}>
      {catalog.packages.map(pack => <PackageCard key={pack.id} pack={pack} t={t} busy={busy} open={open}
        activate={activate} openForm={openForm} exportFile={exportFile} />)}
      <LibraryCard name={t('packCreate')} label={t('packCreate')} description={t('packNewHint')}
        cover={<PromptPackageGeometry variant="new" />} disabled={busy} onOpen={create} />
    </div>}
  </section>
  return renderLibrary ? renderLibrary(library) : library
}

function PackageCard({ pack, t, busy, open, activate, openForm, exportFile }: {
  pack: PromptPackage
  t: Translate
  busy: boolean
  open: (pack: PromptPackage) => void
  activate: (pack: PromptPackage) => void
  openForm: (form: Form) => void
  exportFile: (pack: PromptPackage) => void
}) {
  const [more, show] = useState(false)
  const name = pack.builtin ? t('packDefault') : pack.name
  const edit = useCallback(() => { open(pack) }, [open, pack])
  const enable = useCallback(() => { activate(pack) }, [activate, pack])
  const toggle = useCallback(() => { show(value => !value) }, [])
  const close = useCallback(() => { show(false) }, [])
  const choose = useCallback((id: string) => {
    show(false)
    if (id === 'export') exportFile(pack)
    else if (id === 'rename' || id === 'copy' || id === 'delete') openForm({ kind: id, pack })
  }, [exportFile, openForm, pack])
  return <LibraryCard name={name} label={t('packEdit') + ' · ' + name} disabled={busy}
    cover={<PromptPackageGeometry rows={pack.moduleCount} />} badge={pack.active ? t('packActive') : undefined}
    description={pack.builtin ? t('packDefaultDescription') : pack.description || t('packEmpty')}
    meta={t('packCount').replace('{count}', String(pack.moduleCount))} onOpen={edit}
    actions={<>
      <Button disabled={busy} onClick={edit}>{t('packEdit')}</Button>
      {!pack.active && <Button disabled={busy} onClick={enable}>{t('packActivate')}</Button>}
      <Menu align="end" autoFocus open={more} portal onClose={close} onSelect={choose}
        anchor={<Button disabled={busy} variant="ghost" aria-label={t('actionMore').replace('{name}', () => name)}
          aria-expanded={more} aria-haspopup="menu" onClick={toggle}><IconEllipsisOutlineRegular size={16} /></Button>}
        items={[
          { id: 'copy', label: t('packCopy') },
          { id: 'rename', label: t('packRename'), disabled: pack.builtin },
          { id: 'export', label: t('packExport') },
          { id: 'delete', label: t('packDelete'), danger: true, disabled: pack.active || pack.builtin },
        ]} />
    </>} />
}

function PackageForm({ form, t, busy, error, onClose, submit }: {
  form: Form
  t: Translate
  busy: boolean
  error: string | undefined
  onClose: () => void
  submit: (name: string, description: string) => void
}) {
  const [name, setName] = useState(form.kind === 'new' ? '' : form.kind === 'copy' ? t('packMine') : form.pack.name)
  const [description, setDescription] = useState(form.kind === 'new' ? '' : form.pack.description)
  const rename = useCallback((event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }, [])
  const describe = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => { setDescription(event.target.value) }, [])
  const save = useCallback(() => { submit(name.trim(), description.trim()) }, [submit, name, description])
  const props = { t, busy, error, onClose }
  if (form.kind === 'delete') return <ConfirmDeleteDialog {...props} title={t('packDelete')} confirmLabel={t('packDelete')}
    description={t('packConfirmDelete').replace('{name}', () => form.pack.name)} onConfirm={save} />
  if (form.kind === 'restore') return <FormDialog {...props} size="sm" title={t('packRestore')} description={t('packRestoreHint')}
    submitLabel={t('packRestore')} onSubmit={save} />
  return <FormDialog {...props} title={t(form.kind === 'copy' ? 'packCopy' : form.kind === 'new' ? 'packCreate' : 'packRename')}
    submitLabel={t('packSave')} submitDisabled={!name.trim()} onSubmit={save}>
    <Field label={t('packName')}><TextInput value={name} maxLength={120} onChange={rename} /></Field>
    {form.kind !== 'copy' && <Field label={t('packDescription')}>
      <TextArea value={description} maxLength={500} onChange={describe} />
    </Field>}
  </FormDialog>
}

/** Open the selected capability even when a conversation has no visible canvas.
 * @param props - Library actions and the active shortcut.
 * @returns A dismissible library or nothing until a shortcut is selected.
 */
export function PromptShortcut({ focus, ...props }: PromptModulesSettingsSectionProps & { focus: PriceFocus<PromptFocus> }) {
  const target = useSyncExternalStore(focus.subscribe, focus.getSnapshot)
  const renderLibrary = useCallback((library: ReactNode) => (
    <Dialog size="page" t={props.t} title={props.t('promptsNav')} onClose={focus.consume}>{library}</Dialog>
  ), [focus, props.t])
  return target ? <PromptModulesSettingsSection {...props} focus={focus} renderLibrary={renderLibrary} /> : null
}
