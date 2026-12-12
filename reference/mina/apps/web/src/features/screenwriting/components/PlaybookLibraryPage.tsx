import * as uiMessages from '@mina/i18n/messages'
import { SelectField } from '@mina/ui/components/select-field'
/** 提供方法包列表、阶段语义封面与新建/导入入口。 */
import { useState } from 'react'
import { Link,useNavigate } from '@tanstack/react-router'
import { ArrowLeft,CircleOff,Copy,Download,MoreHorizontal,Plus,SquarePen,Star,Trash2,Upload } from 'lucide-react'
import { formatRelativeTime } from '@mina/i18n'
import type { ScriptPlaybook } from '@mina/contracts/modules/screenwriting'
import {
AlertDialog,
AlertDialogAction,
AlertDialogCancel,
AlertDialogContent,
AlertDialogDescription,
AlertDialogFooter,
AlertDialogHeader,
AlertDialogTitle,
} from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { Dialog,DialogContent,DialogFooter,DialogHeader,DialogTitle } from '@mina/ui/components/dialog'
import { DropdownMenu,DropdownMenuContent,DropdownMenuItem,DropdownMenuSeparator,DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Textarea } from '@mina/ui/components/textarea'
import { useI18n,useMessages } from '../../../app/i18n-provider'
import { screenwritingClient } from '../api/screenwriting.client'
import { usePlaybooks } from '../hooks/use-screenwriting'
import { MarketContentDialog } from '../../market/components/market-content-dialog'

// The projects board's frame, header and cards: method packs are things you
// own and open, and three boards that behave alike now look alike.
const pageClassName = 'grid h-full min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-background text-foreground'
const pageHeaderClassName = 'flex flex-wrap items-center justify-between gap-4 border-b border-border px-8 py-6 max-md:px-5'
const pageTitleClassName = 'm-0 truncate text-xl leading-tight font-semibold tracking-tight text-foreground'
const backLinkClassName = 'mt-0.5 flex size-7 flex-none items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
const bodyClassName = 'min-h-0 min-w-0 overflow-y-auto px-8 py-7 [scrollbar-gutter:stable] max-md:px-5'
const gridClassName = 'grid min-w-0 gap-5 [grid-template-columns:repeat(auto-fill,minmax(min(100%,15rem),1fr))]'
const cardClassName = 'group relative flex min-w-0 flex-col rounded-xl border border-border bg-background p-2.5 transition-[border-color,box-shadow] hover:border-input hover:shadow-sm'
const newCardClassName = 'group flex min-w-0 flex-col overflow-hidden rounded-xl border border-border/80 bg-muted/15 p-2.5 text-left transition-[border-color,box-shadow,background-color] hover:border-foreground/25 hover:bg-muted/35 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50'
const previewClassName = 'relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden rounded-md bg-muted'

export function PlaybookLibraryPage() {
  const [reading, setReading] = useState<{ id: string; title: string; purchaseId?: string | undefined }>()
  const m = useMessages()
  const { locale } = useI18n()
  const navigate = useNavigate()
  const playbooks = usePlaybooks()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [transferError, setTransferError] = useState(false)
  const [checkingImport, setCheckingImport] = useState(false)
  const [pendingImport, setPendingImport] = useState<{ input: unknown; preview: Awaited<ReturnType<typeof screenwritingClient.playbooks.previewImport>> }>()
  const [pendingDelete, setPendingDelete] = useState<ScriptPlaybook>()
  const scriptLocale = locale.startsWith('zh') ? 'zh-Hans' : 'en'
  const [seedLocale, setSeedLocale] = useState<'en' | 'zh-Hans'>(scriptLocale)

  const create = () => {
    if (!name.trim()) return
    playbooks.create.mutate({ description, locale: seedLocale, mode: 'blank', name: name.trim() }, {
      onSuccess: ({ item }) => {
        setOpen(false)
        setName('')
        setDescription('')
        void navigate({ params: { playbookId: item.id }, search: { stage: 1 }, to: '/script/methods/$playbookId' })
      },
    })
  }
  // A copy carries the source's stages and the modules its steps use, and opens for editing.
  const duplicate = (source: ScriptPlaybook) => {
    playbooks.create.mutate({ description: source.description, locale: source.locale, mode: 'fork', name: m.script_playbook_copy_name({ name: source.name }), sourceId: source.id }, {
      onSuccess: ({ item }) => void navigate({ params: { playbookId: item.id }, search: { stage: 1 }, to: '/script/methods/$playbookId' }),
    })
  }

  return <div className={pageClassName}>
    <header className={pageHeaderClassName}>
      <div className="flex min-w-0 items-start gap-2.5">
        <Link aria-label={m.script_workbench_library_title()} className={backLinkClassName} to="/script">
          <ArrowLeft aria-hidden="true" size={17} />
        </Link>
        <div className="grid min-w-0 gap-2">
          <h1 className={pageTitleClassName}>{m.script_playbook_library_title()}</h1>
          <p className="m-0 text-sm leading-relaxed text-muted-foreground">{m.script_playbook_library_subtitle()}</p>
        </div>
      </div>
      <div className="flex flex-none items-center gap-2">
        <Button asChild className="h-10 gap-2 rounded-lg border-border/70 bg-muted/30 px-4 shadow-none hover:bg-muted" variant="outline">
          <label className="cursor-pointer">
            <Upload aria-hidden="true" size={16} />
            {m.script_playbook_import()}
            <input accept="application/json,.json" className="sr-only" disabled={checkingImport || playbooks.importPlaybook.isPending} onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (!file) return
              setTransferError(false)
              setCheckingImport(true)
              void file.text()
                .then(async (value) => {
                  const input: unknown = JSON.parse(value)
                  setPendingImport({ input, preview: await screenwritingClient.playbooks.previewImport(input) })
                })
                .catch(() => setTransferError(true))
                .finally(() => setCheckingImport(false))
            }} type="file" />
          </label>
        </Button>
        <Button className="h-10 gap-2 rounded-lg px-4 shadow-xs" onClick={() => setOpen(true)}>
          <Plus aria-hidden="true" size={16} />
          {m.script_playbook_create()}
        </Button>
      </div>
    </header>

    <div className={bodyClassName}>
      <div className="mb-4 flex min-w-0 items-baseline gap-x-3">
        <h2 className="m-0 truncate text-sm font-semibold leading-tight text-foreground">{m.script_playbook_section_title()}</h2>
        <span className="text-xs leading-tight text-muted-foreground tabular-nums">{playbooks.data.length}</span>
      </div>

      {transferError ? <p className="mb-3 text-xs text-destructive" role="alert">{m.script_playbook_transfer_failed()}</p> : null}
      {checkingImport ? <p className="mb-3 text-xs text-muted-foreground" role="status">{uiMessages.ui_checking_the_method_modules_and_rules({}, { locale: scriptLocale })}</p> : null}

      <div className={gridClassName}>
        {playbooks.data.filter((item) => !item.market).map((item) => <PlaybookCard
          key={item.id}
          duplicating={playbooks.create.isPending}
          locale={locale.startsWith('zh') ? 'zh-Hans' : 'en'}
          onDelete={() => setPendingDelete(item)}
          onDuplicate={() => duplicate(item)}
          onExport={() => {
            setTransferError(false)
            void screenwritingClient.playbooks.export(item.id, item.locale)
              .then((value) => downloadPlaybook(item.name, value))
              .catch(() => setTransferError(true))
          }}
          onSetDefault={() => item.isDefault ? playbooks.deactivate.mutate(item.id) : playbooks.setDefault.mutate(item.id)}
          playbook={item}
        />)}
        {playbooks.isLoading ? null : <button className={newCardClassName} onClick={() => setOpen(true)} type="button">
          <span className={previewClassName}><PlaybookStageGeometry draft /></span>
          <span className="flex w-full items-center justify-between gap-3 px-1.5 py-3.5">
            <span className="grid min-w-0 gap-1">
              <span className="truncate text-sm font-medium text-foreground">{m.script_playbook_create()}</span>
              <span className="truncate text-xs text-muted-foreground">{m.script_playbook_create_card_hint()}</span>
            </span>
            <span className="grid size-7 shrink-0 place-items-center rounded-full border border-border bg-background text-muted-foreground transition-colors group-hover:bg-foreground group-hover:text-background">
              <Plus aria-hidden="true" size={15} strokeWidth={1.5} />
            </span>
          </span>
        </button>}
      </div>

      {playbooks.data.some((item) => item.market) ? <section className="mt-8 grid gap-4" aria-labelledby="playbooks-purchased">
        <div className="flex min-w-0 items-baseline gap-x-3">
          <h2 id="playbooks-purchased" className="m-0 truncate text-sm font-semibold leading-tight text-foreground">{m.market_purchased_group()}</h2>
          <Link to="/account/market/purchases" className="text-xs text-muted-foreground hover:text-foreground">{m.market_purchases_title()}</Link>
        </div>
        <div className={gridClassName}>
          {playbooks.data.filter((item) => item.market).map((item) => <MarketMethodCard key={item.id} playbook={item}
            onRead={() => setReading({ id: item.market!.listingId, title: item.market!.title, ...(item.market!.purchaseId ? { purchaseId: item.market!.purchaseId } : {}) })}
            onRemove={() => setPendingDelete(item)}
            onSetDefault={() => item.isDefault ? playbooks.deactivate.mutate(item.id) : playbooks.setDefault.mutate(item.id)} />)}
        </div>
      </section> : null}
      {reading ? <MarketContentDialog listing={reading} open onClose={() => setReading(undefined)} /> : null}
    </div>

    <Dialog open={Boolean(pendingImport)} onOpenChange={(value) => { if (!value && !playbooks.importPlaybook.isPending) setPendingImport(undefined) }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{uiMessages.ui_review_import({}, { locale: scriptLocale })}</DialogTitle></DialogHeader>
        {pendingImport ? <div className="grid gap-3 text-sm">
          <p>{uiMessages.ui_includes_stages_and_modules({ value1: pendingImport.preview.stages, value2: pendingImport.preview.modules }, { locale: scriptLocale })}</p>
          {!pendingImport.preview.valid ? <div role="alert" className="grid gap-2 text-destructive">
            <p>{uiMessages.ui_fix_these_issues_in_the_file_before_importing({}, { locale: scriptLocale })}</p>
            <ul className="list-disc space-y-1 pl-5 break-words">{pendingImport.preview.diagnostics.map((detail, index) => <li key={index}>{detail}</li>)}</ul>
          </div> : <p className="text-muted-foreground">{uiMessages.ui_this_creates_a_new_method_and_leaves_the_source({}, { locale: scriptLocale })}</p>}
          {transferError ? <p role="alert" className="text-destructive">{m.script_playbook_transfer_failed()}</p> : null}
        </div> : null}
        <DialogFooter>
          <Button variant="outline" disabled={playbooks.importPlaybook.isPending} onClick={() => setPendingImport(undefined)}>{uiMessages.storage_cancel({}, { locale: scriptLocale })}</Button>
          <Button disabled={!pendingImport?.preview.valid || playbooks.importPlaybook.isPending} onClick={() => {
            if (!pendingImport) return
            setTransferError(false)
            playbooks.importPlaybook.mutate(pendingImport.input, { onSuccess: () => setPendingImport(undefined), onError: () => setTransferError(true) })
          }}>{m.script_playbook_import()}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog onOpenChange={setOpen} open={open}>
      <DialogContent>
        <DialogHeader><DialogTitle>{m.script_playbook_create()}</DialogTitle></DialogHeader>
        <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); create() }}>
          <div className="grid gap-2">
            <Label htmlFor="playbook-name">{m.script_playbook_name()}</Label>
            <Input autoFocus id="playbook-name" onChange={(event) => setName(event.target.value)} value={name} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="playbook-locale">{m.script_playbook_seed_language()}</Label>
            <SelectField
              className="w-full"
              id="playbook-locale"
              onValueChange={(nextValue) => setSeedLocale(nextValue as 'en' | 'zh-Hans')}
              value={String(seedLocale)}
              options={[{ value: "zh-Hans", label: m.script_workbench_language_zh() }, { value: "en", label: m.script_workbench_language_en() }]}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="playbook-description">{m.script_playbook_description()}</Label>
            <Textarea id="playbook-description" onChange={(event) => setDescription(event.target.value)} value={description} />
          </div>
          <p className="text-xs leading-5 text-muted-foreground">{m.script_playbook_create_hint()}</p>
          <DialogFooter>
            <Button onClick={() => setOpen(false)} type="button" variant="ghost">{m.script_workbench_cancel()}</Button>
            <Button disabled={!name.trim() || playbooks.create.isPending} type="submit">{m.script_playbook_create()}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <AlertDialog onOpenChange={(next) => { if (!next) setPendingDelete(undefined) }} open={Boolean(pendingDelete)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.script_playbook_delete()}</AlertDialogTitle>
          <AlertDialogDescription>{m.script_playbook_delete_confirm({ name: pendingDelete?.name ?? '' })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.script_workbench_cancel()}</AlertDialogCancel>
          <AlertDialogAction
            disabled={playbooks.delete.isPending}
            onClick={() => {
              if (pendingDelete) playbooks.delete.mutate(pendingDelete.id)
              setPendingDelete(undefined)
            }}
          >
            {m.script_playbook_delete()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

/** A method held through the market: read (if public), made default, or taken off the list; never edited. */
function MarketMethodCard({ playbook, onRead, onRemove, onSetDefault }: { playbook: ScriptPlaybook; onRead(): void; onRemove(): void; onSetDefault(): void }) {
  const m = useMessages()
  const market = playbook.market!
  const readable = market.visibility === 'public'
  const meta = [m.market_package_by({ seller: market.sellerName }), readable ? undefined : m.market_hidden_hint(), market.usable ? undefined : m.market_package_unusable()].filter(Boolean).join(' · ')
  return <article className={cardClassName}>
    <button type="button" disabled={!readable} onClick={onRead} aria-label={m.market_view_prompts()} className="block w-full rounded-md focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
      <div className={previewClassName}>
        <PlaybookStageGeometry isDefault={playbook.isDefault} />
        {playbook.isDefault ? <span className="absolute left-2.5 top-2.5 inline-flex h-6 items-center gap-1.5 rounded-full bg-background px-2 text-xs font-medium text-foreground ring-1 ring-border">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />{m.script_playbook_default()}</span> : null}
      </div>
    </button>
    <div className="flex min-w-0 items-start justify-between gap-2 px-1 pb-1 pt-3.5">
      <div className="grid min-w-0 gap-1.5">
        <h3 className="m-0 truncate text-sm leading-tight font-medium text-foreground">{playbook.name}</h3>
        <p className="m-0 truncate text-xs text-foreground-quaternary">{meta}</p>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label={m.projects_more_actions({ title: playbook.name })} className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground" size="icon-sm" variant="ghost"><MoreHorizontal aria-hidden="true" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          {readable ? <DropdownMenuItem onClick={onRead}><SquarePen aria-hidden="true" className="size-4" />{m.market_view_prompts()}</DropdownMenuItem> : null}
          <DropdownMenuItem disabled={!market.usable && !playbook.isDefault} onClick={onSetDefault}>
            {playbook.isDefault ? <CircleOff aria-hidden="true" className="size-4" /> : <Star aria-hidden="true" className="size-4" />}
            {playbook.isDefault ? m.prompt_package_deactivate() : m.script_playbook_set_default()}
          </DropdownMenuItem>
          {playbook.isDefault ? null : <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onRemove} variant="destructive"><Trash2 aria-hidden="true" className="size-4" />{m.market_package_remove()}</DropdownMenuItem>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  </article>
}

function PlaybookCard({ duplicating, locale, onDelete, onDuplicate, onExport, onSetDefault, playbook }: {
  duplicating: boolean
  locale: 'en' | 'zh-Hans'
  onDelete(): void
  onDuplicate(): void
  onExport(): void
  onSetDefault(): void
  playbook: ScriptPlaybook
}) {
  const m = useMessages()
  const meta = [
    playbook.isSystem ? m.prompt_package_system_read_only() : undefined,
    playbook.locale === 'zh-Hans' ? m.script_workbench_language_zh() : m.script_workbench_language_en(),
    formatRelativeTime(playbook.updatedAt, locale),
  ].filter(Boolean).join(' · ')
  const link = { params: { playbookId: playbook.id }, search: { stage: 1 }, to: '/script/methods/$playbookId' } as const

  return <article className={cardClassName}>
    <Link
      aria-label={m.script_playbook_open({ name: playbook.name })}
      className="block rounded-md focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
      {...link}
    >
      <div className={previewClassName}>
        <PlaybookStageGeometry isDefault={playbook.isDefault} />
        {playbook.isDefault ? (
          <span className="absolute left-2.5 top-2.5 inline-flex h-6 items-center gap-1.5 rounded-full bg-background px-2 text-xs font-medium text-foreground ring-1 ring-border">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
            {m.script_playbook_default()}
          </span>
        ) : null}
      </div>
    </Link>
    <div className="flex min-w-0 items-start justify-between gap-2 px-1 pb-1 pt-3.5">
      <Link className="grid min-w-0 gap-1.5 text-left focus-visible:outline-none" tabIndex={-1} {...link}>
        <h3 className="m-0 truncate text-sm leading-tight font-medium text-foreground">{playbook.name}</h3>
        <p className="m-0 truncate text-xs text-muted-foreground">{playbook.description || m.script_playbook_no_description()}</p>
        <p className="m-0 truncate text-xs text-foreground-quaternary">{meta}</p>
      </Link>
      {/* Actions live in one menu rather than icons that only appear on hover. */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label={m.projects_more_actions({ title: playbook.name })} className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground" size="icon-sm" variant="ghost">
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem asChild>
            <Link {...link}><SquarePen aria-hidden="true" className="size-4" />{m.script_playbook_open_action()}</Link>
          </DropdownMenuItem>
          {playbook.isSystem ? null : <DropdownMenuItem onClick={onSetDefault}>
            {playbook.isDefault ? <CircleOff aria-hidden="true" className="size-4" /> : <Star aria-hidden="true" className="size-4" />}
            {playbook.isDefault ? m.prompt_package_deactivate() : m.script_playbook_set_default()}
          </DropdownMenuItem>}
          <DropdownMenuItem disabled={duplicating} onClick={onDuplicate}><Copy aria-hidden="true" className="size-4" />{m.script_playbook_duplicate()}</DropdownMenuItem>
          <DropdownMenuItem onClick={onExport}><Download aria-hidden="true" className="size-4" />{m.script_playbook_export()}</DropdownMenuItem>
          {/* The default pack cannot be deleted, so the menu does not offer it. */}
          {playbook.isDefault || playbook.isSystem ? null : <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onDelete} variant="destructive"><Trash2 aria-hidden="true" className="size-4" />{m.script_playbook_delete()}</DropdownMenuItem>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  </article>
}

/**
 * A method as a flat sheet: four stages on one rail, each with its modules —
 * the shape of a method in the same line weight and tokens as the canvas
 * board. The draft variant is the empty sheet with the board's add mark.
 */
export function PlaybookStageGeometry({ draft = false, isDefault = false }: {
  draft?: boolean
  isDefault?: boolean
}) {
  const m = useMessages()
  return (
    <svg aria-label={draft ? m.script_playbook_create() : m.script_playbook_preview_label()} className="size-full" data-visual="playbook-stages" fill="none" role="img" viewBox="0 0 320 200">
      <rect x="80" y="40" width="160" height="120" rx="6" fill="var(--background)" stroke="var(--input)" />
      <path d="M80 60h160" stroke="var(--border)" />
      <path d="M92 50h26" stroke="var(--foreground-faint)" strokeWidth="2" strokeLinecap="round" />
      {draft ? (
        <path d="M152 110h16m-8-8v16" stroke="var(--foreground-quaternary)" strokeWidth="1.5" strokeLinecap="round" />
      ) : <>
        <path d="M96 78v60" stroke="var(--border)" />
        {[0, 1, 2, 3].map((stage) => {
          const y = 78 + stage * 20
          return <g key={stage}>
            <circle cx="96" cy={y} r="3" fill={isDefault && stage === 0 ? 'var(--success)' : 'var(--foreground-quaternary)'} />
            <path d={`M108 ${y}h${[74, 58, 68, 50][stage]}`} stroke="var(--foreground-faint)" strokeWidth="2" strokeLinecap="round" />
            {[0, 1, 2].map((module) => (
              <rect fill={module <= stage % 3 ? 'var(--foreground-faint)' : 'var(--border)'} height="4" key={module} rx="1" width="4" x={206 + module * 7} y={y - 2} />
            ))}
          </g>
        })}
      </>}
    </svg>
  )
}

function downloadPlaybook(name: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.download = `${name.replaceAll(/[^\p{L}\p{N}._-]+/gu, '-') || 'script-playbook'}.json`
  anchor.href = url
  anchor.click()
  URL.revokeObjectURL(url)
}
