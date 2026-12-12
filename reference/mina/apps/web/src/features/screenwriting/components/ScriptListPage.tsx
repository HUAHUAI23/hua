/** 提供剧本库列表、书本语义封面与新建剧本入口。 */
import { useCallback,useMemo,useRef,useState } from 'react'
import { Link,useNavigate } from '@tanstack/react-router'
import { Archive,ArchiveRestore,BookOpenText,Pencil,Plus,Trash2 } from 'lucide-react'
import { formatRelativeTime } from '@mina/i18n'
import { SCRIPT_TEXT_MAX_CHARS, type Script, type ScriptPlaybookChoice } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@mina/ui/components/select'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { RenameDialog } from '../../../components/form/RenameDialog'
import { useLargeTextField } from '../../../components/form/use-large-text-field'
import { ListSearchField, SearchEmptyState } from '../../../components/search/ListSearchField'
import { HighlightMatch, matchesSearch, useListSearchQuery } from '../../../components/search/list-search'
import { useI18n,useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useScripts } from '../hooks/use-screenwriting'
import { fieldLabelClassName, MethodDialog, wellSelectClassName } from './method-editor-ui'
import { ScriptMethodPicker } from './ScriptMethodPicker'

const statusSteps: Record<Script['status'], number> = { archived: 0, completed: 4, drafting: 1 }
const pageClassName = 'grid h-full min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-background text-foreground'
const pageHeaderClassName = 'flex min-h-14 items-center justify-between gap-4 border-b border-border px-6 max-md:min-h-12 max-md:flex-wrap max-md:gap-y-2 max-md:px-4 max-md:py-2'
const bodyClassName = 'min-h-0 min-w-0 overflow-y-auto px-6 py-5 [scrollbar-gutter:stable] max-md:px-4'
const gridClassName = 'grid min-w-0 justify-start gap-6 [grid-template-columns:repeat(auto-fill,16.125rem)] max-sm:grid-cols-1'
const cardClassName = 'group relative w-[16.125rem] min-w-0 overflow-hidden rounded-lg border border-border bg-surface-container-lowest transition-[border-color,box-shadow,transform] hover:-translate-y-0.5 hover:border-input hover:shadow-sm'
const newCardClassName = 'group w-[16.125rem] min-w-0 overflow-hidden rounded-lg border border-dashed border-border bg-transparent text-left transition-[border-color,background-color,transform] hover:-translate-y-0.5 hover:border-input hover:bg-accent/35 focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none'
const actionButtonClassName = 'h-7 rounded-md bg-background px-2 text-micro text-muted-foreground opacity-0 ring-1 ring-border/70 transition-[opacity,color,background-color] hover:bg-background hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 max-md:opacity-100'
// The view filter belongs beside the page title, the way the studio puts its
// stage switcher there. Stacking it under the header actions left a band of
// dead space with two right-aligned clusters fighting for the same edge.
const sectionHeaderClassName = 'mb-3 flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1'
const segmentedClassName = 'flex flex-none items-center gap-0.5 rounded-md bg-muted p-0.5'
const segmentBaseClassName = 'inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs'

const segmentClassName = (active: boolean): string => active
  ? `${segmentBaseClassName} bg-background font-medium text-foreground shadow-sm`
  : `${segmentBaseClassName} text-muted-foreground transition-colors hover:text-foreground`

type ScriptLibraryView = 'active' | 'archived'

export const getScriptsForLibraryView = (scripts: Script[], view: ScriptLibraryView): Script[] => scripts.filter(
  (script) => view === 'archived' ? script.status === 'archived' : script.status !== 'archived',
)

export function ScriptListPage({ initialQuery, onQueryChange }: {
  /** The search in the address bar (`?q=`), and how the page writes it back. */
  initialQuery?: string | undefined
  onQueryChange?(query: string | undefined): void
} = {}) {
  const m = useMessages()
  const { locale } = useI18n()
  const navigate = useNavigate()
  const scripts = useScripts()
  const [renaming, setRenaming] = useState<Script>()
  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState('')
  const [selectedMethod, setSelectedMethod] = useState<ScriptPlaybookChoice>()
  // Uncontrolled, so pasting a treatment does not make every later keystroke
  // re-render the dialog. The draft survives cancel/reopen through the ref.
  const material = useLargeTextField()
  const materialDraft = useRef('')
  const [scriptLocale, setScriptLocale] = useState<'en' | 'zh-Hans'>(locale.startsWith('zh') ? 'zh-Hans' : 'en')
  const [view, setView] = useState<ScriptLibraryView>('active')
  const activeCount = useMemo(() => getScriptsForLibraryView(scripts.data, 'active').length, [scripts.data])
  const archivedCount = scripts.data.length - activeCount
  const [query, setQuery] = useListSearchQuery(initialQuery, (next) => onQueryChange?.(next))
  const searching = query.trim().length > 0
  // The search narrows the view that is open; the segment counts stay the
  // library's totals so switching views still says what is behind them.
  const visibleScripts = useMemo(
    () => getScriptsForLibraryView(scripts.data, view).filter((script) => matchesSearch(query, script.title, script.logline)),
    [query, scripts.data, view],
  )
  const openCreate = (name = '') => {
    setTitle(name)
    // No explicit selection means the server binds the account default at save time.
    setSelectedMethod(undefined)
    setCreating(true)
  }

  // The field mounts with the dialog (inside its portal), so the draft is put
  // back when the node attaches. Depends on the writer, not on the whole field:
  // `material` is a fresh object on every render, and a new callback would
  // re-attach and overwrite what is being typed.
  const { ref: materialRef, write: writeMaterial } = material
  const attachMaterial = useCallback((node: HTMLTextAreaElement | null) => {
    materialRef.current = node
    if (node) writeMaterial(materialDraft.current)
  }, [materialRef, writeMaterial])

  // The material draft survives cancel/reopen; the field itself unmounts with the dialog.
  const closeCreate = () => {
    materialDraft.current = material.read()
    setCreating(false)
  }

  const submit = () => scripts.create.mutate({
    ...(material.read().trim() ? { initialInput: material.read().trim() } : {}),
    locale: scriptLocale,
    ...(selectedMethod ? { playbookId: selectedMethod.id } : {}),
    title: title.trim(),
  }, {
    onSuccess: ({ item }) => {
      setCreating(false)
      void navigate({ params: { scriptId: item.id }, search: {}, to: '/script/$scriptId' })
    },
  })

  return (
    <div className={pageClassName}>
      <header className={pageHeaderClassName}>
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="m-0 truncate text-base leading-tight font-semibold">{m.script_workbench_library_title()}</h1>
          <div aria-label={m.script_workbench_library_view()} className={segmentedClassName} role="group">
            <button aria-pressed={view === 'active'} className={segmentClassName(view === 'active')} onClick={() => setView('active')} type="button">
              {m.script_workbench_active_scripts()}<span className="tabular-nums text-foreground-quaternary">{activeCount}</span>
            </button>
            <button aria-pressed={view === 'archived'} className={segmentClassName(view === 'archived')} onClick={() => setView('archived')} type="button">
              {m.script_workbench_archived_scripts()}<span className="tabular-nums text-foreground-quaternary">{archivedCount}</span>
            </button>
          </div>
        </div>
        <div className="flex flex-none items-center gap-2 max-md:w-full">
          <ListSearchField className="max-md:mr-auto" label={m.script_workbench_search_label()} onChange={setQuery} placeholder={m.script_workbench_search_placeholder()} value={query} />
          <Button asChild className="h-8 rounded-md px-3 text-sm max-md:px-2" variant="outline">
            <Link to="/script/methods"><BookOpenText aria-hidden="true" /><span className="max-md:sr-only">{m.script_playbook_library_title()}</span></Link>
          </Button>
          <Button className="h-8 rounded-md px-3 text-sm" onClick={() => openCreate()}>
            <Plus aria-hidden="true" />{m.script_workbench_create()}
          </Button>
        </div>
      </header>
      <div className={bodyClassName}>
        <div className={sectionHeaderClassName}>
          {searching ? <>
            <h2 className="m-0 truncate text-sm font-semibold leading-tight">{m.list_search_results()}</h2>
            <span className="text-xs leading-tight text-muted-foreground tabular-nums">{visibleScripts.length}</span>
          </> : <>
            <h2 className="m-0 truncate text-sm font-semibold leading-tight">{m.script_workbench_section_title()}</h2>
            <p className="m-0 text-xs leading-tight text-muted-foreground">{m.script_workbench_library_subtitle()}</p>
          </>}
        </div>
        <div className={gridClassName}>
          {visibleScripts.map((script) => (
            <ScriptCard
              key={script.id}
              locale={locale}
              onArchive={() => {
                if (window.confirm(m.script_workbench_archive_confirm({ title: script.title }))) {
                  scripts.update.mutate({ input: { status: 'archived' }, scriptId: script.id })
                }
              }}
              onDelete={() => {
                if (window.confirm(m.script_workbench_delete_confirm({ title: script.title }))) scripts.remove.mutate(script.id)
              }}
              highlight={query}
              onRename={() => setRenaming(script)}
              onRestore={() => scripts.update.mutate({ input: { status: 'drafting' }, scriptId: script.id })}
              script={script}
            />
          ))}
          {!scripts.isLoading && searching && visibleScripts.length === 0 ? (
            <SearchEmptyState
              createLabel={m.script_workbench_create_named({ name: query.trim() })}
              onClear={() => setQuery('')}
              onCreate={view === 'active' ? () => openCreate(query.trim()) : undefined}
              query={query}
            />
          ) : null}
          {!scripts.isLoading && view === 'active' && !(searching && visibleScripts.length === 0) ? (
            <button className={newCardClassName} onClick={() => openCreate(query.trim())} type="button">
              <ScriptBookGeometry draft />
              <span className="block border-t border-dashed border-border px-3 py-3">
                <span className="block truncate text-caption font-medium">{searching ? m.script_workbench_create_named({ name: query.trim() }) : m.script_workbench_create()}</span>
                <span className="mt-1 block truncate text-xs text-muted-foreground">{m.script_workbench_empty_title()}</span>
              </span>
            </button>
          ) : null}
          {!scripts.isLoading && !searching && view === 'archived' && visibleScripts.length === 0 ? (
            <p className="col-span-full py-8 text-sm text-muted-foreground">{m.script_workbench_archived_empty()}</p>
          ) : null}
        </div>
      </div>

      {renaming ? <RenameDialog key={renaming.id} name={renaming.title} maxLength={300}
        onClose={() => setRenaming(undefined)}
        onSave={title => scripts.update.mutateAsync({ scriptId: renaming.id, input: { title } })} /> : null}
      {creating ? <MethodDialog
        footer={<>
          <Button onClick={closeCreate} type="button" variant="ghost">{m.script_workbench_cancel()}</Button>
          <Button disabled={!title.trim() || scripts.create.isPending} form="create-script-form" type="submit">
            {m.script_workbench_create()}
          </Button>
        </>}
        onOpenChange={(next) => { if (!next) closeCreate() }}
        title={m.script_workbench_create_title()}
      >
        <form
          className="grid gap-4"
          id="create-script-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (title.trim()) submit()
          }}
        >
          <div className="grid gap-1.5">
            <Label className={fieldLabelClassName} htmlFor="script-title">{m.script_workbench_title_label()}</Label>
            <Input
              autoFocus
              id="script-title"
              maxLength={300}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={m.script_workbench_title_placeholder()}
              value={title}
            />
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label className={fieldLabelClassName} htmlFor="script-input">{m.script_workbench_initial_input()}</Label>
              {material.count > 0 ? <span className="text-xs tabular-nums text-muted-foreground">
                {m.script_workbench_input_count({ count: material.count.toLocaleString() })}
              </span> : null}
            </div>
            {/*
              Fixed field sizing on purpose: the shared textarea grows with its
              content, so a pasted treatment would push the dialog past the
              viewport instead of scrolling inside this box.
            */}
            <Textarea
              className="h-36 resize-none overflow-y-auto field-sizing-fixed leading-6"
              id="script-input"
              maxLength={SCRIPT_TEXT_MAX_CHARS}
              onChange={material.onChange}
              placeholder={m.script_workbench_initial_input_placeholder()}
              ref={attachMaterial}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid min-w-0 gap-1.5">
              <Label className={fieldLabelClassName} htmlFor="script-locale">{m.script_workbench_language()}</Label>
              <Select onValueChange={(value) => setScriptLocale(value as 'en' | 'zh-Hans')} value={scriptLocale}>
                <SelectTrigger className={wellSelectClassName} id="script-locale" title={m.script_workbench_language_hint()}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="zh-Hans">{m.script_workbench_language_zh()}</SelectItem>
                  <SelectItem value="en">{m.script_workbench_language_en()}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label className={fieldLabelClassName} htmlFor="script-playbook">{m.script_playbook_label()}</Label>
              <ScriptMethodPicker id="script-playbook" loadWhileClosed={creating} onSelect={setSelectedMethod}
                selectedId={selectedMethod?.id ?? ''} {...(selectedMethod ? { selectedName: selectedMethod.name, selectedOption: selectedMethod } : {})} />
            </div>
          </div>

          {scripts.create.isError ? (
            <p className="m-0 text-xs text-destructive" role="alert">{getErrorMessage(scripts.create.error, m.script_workbench_action_failed())}</p>
          ) : null}
        </form>
      </MethodDialog> : null}
    </div>
  )
}

function ScriptCard({
  locale,
  highlight = '',
  onArchive,
  onDelete,
  onRestore,
  onRename,
  script,
}: {
  highlight?: string
  locale: 'en' | 'zh-Hans'
  onArchive(): void
  onDelete(): void
  onRename(): void
  onRestore(): void
  script: Script
}) {
  const m = useMessages()
  return (
    <article className={cardClassName}>
      <Link
        aria-label={`${m.script_workbench_continue()}：${script.title}`}
        className="block focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
        params={{ scriptId: script.id }}
        search={{}}
        to="/script/$scriptId"
      >
        <ScriptBookGeometry completedStages={statusSteps[script.status]} />
        <div className="grid min-h-24 gap-2 border-t border-border px-3 py-3">
          <div className="min-w-0">
            <h3 className="m-0 truncate text-caption font-semibold leading-tight"><HighlightMatch query={highlight} text={script.title} /></h3>
            <p className="mt-1 line-clamp-1 text-xs leading-5 text-muted-foreground">
              {script.logline || m.script_workbench_no_logline()}
            </p>
          </div>
          <div className="mt-auto flex items-center justify-between gap-3 text-micro text-foreground-quaternary">
            <span className="truncate">{script.totalEpisodes ? m.script_workbench_episode_count({ count: script.totalEpisodes }) : m.script_workbench_episode_count_pending()}</span>
            <time className="flex-none" dateTime={script.updatedAt}>{formatRelativeTime(script.updatedAt, locale)}</time>
          </div>
        </div>
      </Link>
      <div className="absolute right-2 top-2 flex gap-1">
        <Button aria-label={m.common_rename()} className={actionButtonClassName} onClick={onRename} size="icon-sm" variant="ghost"><Pencil aria-hidden="true" /></Button>
        {script.status === 'archived' ? (
          <Button className={actionButtonClassName} onClick={onRestore} size="sm" variant="ghost">
            <ArchiveRestore aria-hidden="true" />{m.script_workbench_unarchive()}
          </Button>
        ) : (
          <Button className={actionButtonClassName} onClick={onArchive} size="sm" variant="ghost">
            <Archive aria-hidden="true" />{m.script_workbench_archive()}
          </Button>
        )}
        <Button className={actionButtonClassName} onClick={onDelete} size="sm" variant="ghost">
          <Trash2 aria-hidden="true" />{m.script_workbench_delete()}
        </Button>
      </div>
    </article>
  )
}

/** 书脊、对开页和页内节奏共同表达“这是一部正在写的剧本”。 */
export function ScriptBookGeometry({ completedStages = 0, draft = false }: {
  completedStages?: number
  draft?: boolean
}) {
  const m = useMessages()
  return (
    <div
      aria-label={draft ? m.script_workbench_new_book_preview() : m.script_workbench_book_preview({ completed: completedStages })}
      className="relative h-[10.75rem] overflow-hidden bg-linear-to-br from-surface-container-lowest via-surface-container-low to-surface-container-high"
      data-visual="script-book"
      role="img"
    >
      <div aria-hidden="true" className="absolute left-1/2 top-5 flex h-25 w-42 -translate-x-1/2 transition-transform duration-200 group-hover:-translate-y-0.5">
        <span className={cn(
          'relative block w-1/2 rounded-l-xl rounded-br-md border border-r-0 bg-background/92 shadow-sm',
          draft && 'border-dashed bg-background/55 shadow-none',
        )}>
          <span className="absolute inset-x-4 top-5 h-1 rounded-full bg-foreground/12" />
          <span className="absolute left-4 right-7 top-10 h-1 rounded-full bg-foreground/8" />
          <span className="absolute inset-x-4 top-15 h-1 rounded-full bg-foreground/8" />
        </span>
        <span className={cn(
          'relative block w-1/2 rounded-r-xl rounded-bl-md border border-l-0 bg-background/92 shadow-sm',
          draft && 'border-dashed bg-background/55 shadow-none',
        )}>
          <span className="absolute inset-x-4 top-5 h-1 rounded-full bg-foreground/12" />
          <span className="absolute left-7 right-4 top-10 h-1 rounded-full bg-foreground/8" />
          <span className="absolute inset-x-4 top-15 h-1 rounded-full bg-foreground/8" />
          {!draft ? <span className="absolute right-4 top-19 font-mono text-[9px] tabular-nums text-foreground-quaternary">04</span> : null}
        </span>
        <span className="absolute bottom-1 left-1/2 top-1 w-px -translate-x-1/2 bg-border shadow-sm" />
        {draft ? (
          <span className="absolute inset-0 grid place-items-center">
            <span className="grid size-8 place-items-center rounded-full bg-background text-foreground shadow-sm ring-1 ring-border">
              <Plus className="size-4" />
            </span>
          </span>
        ) : null}
      </div>
      {!draft ? (
        <div aria-hidden="true" className="absolute bottom-4 left-1/2 flex -translate-x-1/2 gap-1.5">
          {[1, 2, 3, 4].map((stage) => (
            <span className={stage <= completedStages ? 'h-1 w-7 rounded-full bg-foreground/65' : 'h-1 w-7 rounded-full bg-foreground/12'} key={stage} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
