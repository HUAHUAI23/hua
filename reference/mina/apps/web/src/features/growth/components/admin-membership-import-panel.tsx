import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { MEMBERSHIP_IMPORT_MAX_BYTES, MEMBERSHIP_IMPORT_MAX_ROWS, type MembershipImportBatch, type MembershipImportBatchSummary } from '@mina/contracts/modules/growth'
import { formatDateTime, formatNumber } from '@mina/i18n'
import { ArrowRight, Check, ChevronDown, ChevronRight, CircleCheck, Download, FileSpreadsheet, Gift, History, Loader2, Plus, Upload } from 'lucide-react'
import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Progress } from '@mina/ui/components/progress'
import { SelectField } from '@mina/ui/components/select-field'
import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { AdminPageShell } from '../../admin/components/AdminPageShell'
import { adminAccessOf } from '../../admin/domain/admin-access'
import { useAuth } from '../../auth/components/auth-provider'
import { formatBytes } from '../../storage/domain/storage-domain'
import { listMembershipTiers } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { useMembershipImport } from '../hooks/use-membership-import'
import { MembershipImportRows } from './membership-import-rows'

export function AdminMembershipImportPanel({ batchId, selectBatch }: { batchId: string | undefined; selectBatch(id?: string): void }) {
  const { messages: m } = useI18n()
  const { user } = useAuth()
  const allowed = adminAccessOf(user?.role).administer
  return <AdminPageShell title={m.membership_import_title()} description={m.membership_import_description()} hideTitle>
    {allowed ? <ImportWorkspace batchId={batchId} selectBatch={selectBatch} /> : null}
  </AdminPageShell>
}

function ImportWorkspace({ batchId, selectBatch }: { batchId: string | undefined; selectBatch(id?: string): void }) {
  const { messages: m, locale } = useI18n()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const [worksheets, setWorksheets] = useState<string[]>([])
  const [worksheet, setWorksheet] = useState('')
  const [tierId, setTierId] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [fileError, setFileError] = useState('')
  const generation = useRef(0)
  const flow = useMembershipImport(true, batchId, selectBatch)
  const tiers = useQuery({ queryKey: growthKeys.tiers(), queryFn: listMembershipTiers, refetchOnWindowFocus: false })
  const tier = tiers.data?.items.find(item => item.id === tierId)
  const preview = flow.preview.data
  const busy = flow.inspect.isPending || flow.preview.isPending || flow.execute.isPending
  const resetPreview = () => { flow.preview.reset(); flow.execute.reset() }
  const newGrant = () => {
    generation.current++
    selectBatch(); resetPreview(); flow.inspect.reset()
    setFile(undefined); setWorksheets([]); setWorksheet(''); setFileError('')
  }
  const chooseFile = async (next: File | undefined) => {
    if (!next) return
    const ticket = ++generation.current
    setFile(next); setFileError(''); setWorksheets([]); setWorksheet(''); resetPreview(); selectBatch()
    if (next.size > MEMBERSHIP_IMPORT_MAX_BYTES || !next.name.toLowerCase().endsWith('.xlsx')) { flow.inspect.reset(); setFileError(m.api_error_membership_import_invalid()); return }
    try {
      const result = await flow.inspect.mutateAsync(next)
      if (ticket !== generation.current) return
      setWorksheets(result.worksheets); setWorksheet(result.worksheets[0] ?? '')
    } catch { /* The mutation displays the localized API error below. */ }
  }
  const importError = fileError || (flow.inspect.error ? getErrorMessage(flow.inspect.error) : '') || (flow.preview.error ? getErrorMessage(flow.preview.error) : '')
  const error = (flow.execute.error ? getErrorMessage(flow.execute.error) : '') || (!batchId ? importError : '')
  const limits = m.membership_import_file_limits({ size: formatNumber(MEMBERSHIP_IMPORT_MAX_BYTES / 1024 / 1024, locale), rows: formatNumber(MEMBERSHIP_IMPORT_MAX_ROWS, locale) })

  return <div className="grid min-w-0 max-w-6xl gap-5">
    <header className="flex min-h-8 flex-wrap items-center justify-between gap-3">
      <h1 className="m-0 text-base font-semibold">{m.membership_import_title()}</h1>
      {batchId
        ? <Button variant="outline" disabled={busy} onClick={newGrant}><Plus aria-hidden="true" />{m.membership_import_new()}</Button>
        : <Button variant="ghost" className="text-muted-foreground" asChild><a href="/membership-import-template.xlsx" download><Download aria-hidden="true" />{m.membership_import_template()}</a></Button>}
    </header>
    {!batchId ? <section className="grid min-w-0 gap-3" aria-label={m.membership_import_setup()}>
      <div className="grid min-w-0 gap-4 rounded-md border border-border p-4">
        <div className="grid min-w-0 gap-2">
          <Label htmlFor="membership-import-file">{m.membership_import_file()}</Label>
          <Input id="membership-import-file" ref={input} type="file" accept=".xlsx" className="hidden" tabIndex={-1} aria-label={m.membership_import_file()} disabled={busy} onChange={event => { void chooseFile(event.target.files?.[0]); event.target.value = '' }} />
          <Button variant="ghost" className="h-auto min-h-16 w-full justify-start gap-3 bg-muted px-3 py-3 text-left" disabled={busy} onClick={() => input.current?.click()}>
            <FileSpreadsheet aria-hidden="true" className="size-5 text-muted-foreground" />
            <span className="grid min-w-0 flex-1 gap-1">
              <span className="truncate font-medium" title={file?.name}>{file?.name ?? m.membership_import_choose_file()}</span>
              <span className="truncate text-xs font-normal text-muted-foreground" aria-live="polite">
                {flow.inspect.isPending ? m.membership_import_reading() : file && worksheets.length
                  ? m.membership_import_file_read({ count: formatNumber(worksheets.length, locale), size: formatBytes(file.size, locale) }) : limits}
              </span>
            </span>
            {flow.inspect.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : worksheets.length
              ? <><Check aria-hidden="true" className="text-success" /><span className="hidden text-xs font-normal text-muted-foreground sm:inline">{m.membership_import_change_file()}</span></>
              : <Upload aria-hidden="true" className="text-muted-foreground" />}
          </Button>
        </div>
        <div className="grid min-w-0 items-end gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <div className="grid min-w-0 gap-2"><Label htmlFor="membership-import-worksheet">{m.membership_import_worksheet()}</Label><SelectField id="membership-import-worksheet" className="min-w-0 border-transparent bg-muted hover:bg-accent focus-visible:bg-background" value={worksheet} disabled={busy || !worksheets.length} placeholder={m.membership_import_choose_worksheet()} options={worksheets.map(name => ({ value: name, label: name }))} onValueChange={value => { setWorksheet(value); resetPreview() }} /></div>
          <div className="grid min-w-0 gap-2"><Label htmlFor="membership-import-tier">{m.membership_import_tier()}</Label><SelectField id="membership-import-tier" className="min-w-0 border-transparent bg-muted hover:bg-accent focus-visible:bg-background" value={tierId} disabled={busy || tiers.isPending} placeholder={m.membership_import_choose_tier()} options={tiers.data?.items.map(item => ({ value: item.id, label: item.name })) ?? []} onValueChange={value => { setTierId(value); resetPreview() }} /></div>
          <Button className="w-full sm:col-span-2 sm:w-fit sm:justify-self-end lg:col-span-1" disabled={busy || !file || !worksheet || !tier || Boolean(fileError)} onClick={() => { if (file) flow.preview.mutate({ file, worksheet, tierId }) }}>
            {flow.preview.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.membership_import_preview()}<ArrowRight aria-hidden="true" />
          </Button>
        </div>
        {tiers.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(tiers.error)} <Button variant="link" onClick={() => void tiers.refetch()}>{m.settings_retry()}</Button></p> : null}
      </div>
      <WorkbookRequirements />
    </section> : null}
    {error ? <div role="alert" className="rounded-md border border-destructive/20 px-4 py-3 text-sm text-destructive">{error}</div> : null}
    {!batchId && preview ? <section className="grid min-w-0 gap-4 border-t border-border pt-5" aria-label={m.membership_import_preview()}>
      <div className="flex flex-wrap items-center justify-between gap-3"><div className="grid gap-1.5"><h2 className="m-0 text-sm font-semibold">{m.membership_import_preview_summary({ ready: preview.readyRows, problems: preview.rows.length - preview.readyRows })}</h2><span className="text-xs text-muted-foreground">{m.membership_import_result_tier({ tier: tier?.name ?? '' })}</span></div>
        <Button disabled={!preview.readyRows || busy} onClick={() => setConfirm(true)}><Gift aria-hidden="true" />{m.membership_import_grant({ count: preview.readyRows })}</Button>
      </div>
      <MembershipImportRows key={`${preview.worksheet}-${preview.tierId}`} rows={preview.rows} />
      <p className="m-0 text-xs leading-5 text-muted-foreground">{m.membership_import_effect()}</p>
    </section> : null}
    {batchId && flow.batch.isPending ? <Skeleton className="h-60" /> : null}
    {batchId && flow.batch.isError ? <p role="alert" className="text-sm text-destructive">{getErrorMessage(flow.batch.error)} <Button variant="outline" onClick={() => void flow.batch.refetch()}>{m.settings_retry()}</Button></p> : null}
    {batchId && flow.batch.data ? <BatchResult batch={flow.batch.data} running={flow.execute.isPending} resume={() => flow.execute.mutate(batchId)} /> : null}
    <section className="grid min-w-0 gap-3 border-t border-border pt-5" aria-label={m.membership_import_history()}>
      <h2 className="m-0 text-sm font-semibold">{m.membership_import_history()}</h2>
      {flow.history.isPending ? <Skeleton className="h-16" /> : null}
      {flow.history.isError ? <p className="text-sm text-destructive" role="alert">{getErrorMessage(flow.history.error)} <Button variant="outline" onClick={() => void flow.history.refetch()}>{m.settings_retry()}</Button></p> : null}
      {flow.history.data?.pages[0]?.items.length === 0 ? <div className="flex items-center gap-2.5 py-3 text-xs text-muted-foreground"><History aria-hidden="true" className="size-4 shrink-0" /><span>{m.membership_import_history_empty()}</span></div> : null}
      {flow.history.data ? <ul className="m-0 grid min-w-0 list-none gap-1 p-0">
        {flow.history.data.pages.flatMap(page => page.items).map(item => <li key={item.id} className="min-w-0">
          <HistoryRow item={item} selected={item.id === batchId} disabled={busy} onSelect={() => { flow.execute.reset(); selectBatch(item.id) }} />
        </li>)}
      </ul> : null}
      {flow.history.hasNextPage ? <Button className="justify-self-start" variant="ghost" disabled={flow.history.isFetchingNextPage} onClick={() => void flow.history.fetchNextPage()}>{flow.history.isFetchingNextPage ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.membership_import_more()}</Button> : null}
    </section>
    <AlertDialog open={confirm} onOpenChange={setConfirm}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{m.membership_import_confirm_title()}</AlertDialogTitle><AlertDialogDescription>{m.membership_import_confirm_description({ count: preview?.readyRows ?? 0, tier: tier?.name ?? '' })}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{m.growth_cancel()}</AlertDialogCancel><AlertDialogAction onClick={() => { setConfirm(false); if (preview) flow.execute.mutate(preview) }}>{m.membership_import_confirm()}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>
}

function WorkbookRequirements() {
  const { messages: m } = useI18n()
  return <aside aria-label={m.membership_import_rules_title()} className="min-w-0 rounded-md bg-muted px-3 py-2">
    <Collapsible>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <CollapsibleTrigger asChild>
          <Button size="sm" variant="ghost" className="group -ml-1 justify-start text-xs text-muted-foreground">
            <ChevronDown aria-hidden="true" className="size-3.5 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none" />{m.membership_import_rules_title()}
          </Button>
        </CollapsibleTrigger>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge variant="secondary" className="rounded-sm font-normal">{m.membership_import_phone_header()}</Badge>
          <Badge variant="secondary" className="rounded-sm font-normal">{m.membership_import_months_header()}</Badge>
        </div>
      </div>
      <CollapsibleContent>
        <div className="grid min-w-0 gap-3 px-1 pb-1 pt-3 text-xs leading-5 text-muted-foreground sm:grid-cols-2 lg:grid-cols-3">
          <p className="m-0 sm:col-span-2 lg:col-span-3">{m.membership_import_rules_columns()}</p>
          <div className="grid content-start gap-1"><span className="font-medium text-foreground">{m.membership_import_phone_header()}</span><span>{m.membership_import_phone_help()}</span></div>
          <div className="grid content-start gap-1"><span className="font-medium text-foreground">{m.membership_import_months_header()}</span><span>{m.membership_import_months_help()}</span></div>
          <p className="m-0">{m.membership_import_rules_limits()}</p>
        </div>
      </CollapsibleContent>
    </Collapsible>
  </aside>
}

function HistoryRow({ item, selected, disabled, onSelect }: { item: MembershipImportBatchSummary; selected: boolean; disabled: boolean; onSelect(): void }) {
  const { messages: m, locale } = useI18n()
  return <Button variant="ghost" aria-current={selected ? 'true' : undefined} disabled={disabled} onClick={onSelect}
    className={cn('h-auto min-h-12 w-full justify-start gap-3 px-3 py-2.5 text-left', selected && 'bg-accent')}>
    <Gift aria-hidden="true" className="hidden text-muted-foreground sm:block" />
    <span className="flex min-w-0 flex-1 flex-col gap-x-4 gap-y-1 whitespace-normal sm:flex-row sm:items-center">
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="truncate font-medium">{item.tierName}</span>
        <span className="text-xs font-normal tabular-nums text-muted-foreground">{formatDateTime(item.createdAt, locale)}</span>
      </span>
      {item.status === 'processing' ? <Badge variant="secondary" className="rounded-sm font-normal">{m.membership_import_paused()}</Badge>
        : <span className="text-xs font-normal text-muted-foreground">{m.membership_import_result_counts({ granted: formatNumber(item.grantedRows, locale), skipped: formatNumber(item.problemRows, locale) })}</span>}
    </span>
    <ChevronRight aria-hidden="true" className="text-muted-foreground" />
  </Button>
}

function BatchResult({ batch, running, resume }: { batch: MembershipImportBatch; running: boolean; resume(): void }) {
  const { messages: m, locale } = useI18n()
  const done = batch.status === 'completed'
  const processed = batch.grantedRows + batch.problemRows
  const progressLabel = m.membership_import_progress({ done: processed, total: batch.totalRows })
  const percentage = batch.totalRows ? processed / batch.totalRows * 100 : 0
  return <section className="grid min-w-0 gap-4" aria-label={m.membership_import_result()}>
    <div className="grid gap-3 rounded-md bg-muted px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-1.5">
          <h2 className="m-0 flex items-center gap-2 text-sm font-semibold">
            {done ? <CircleCheck className="size-4 text-success" aria-hidden="true" /> : null}
            <span role="status">{done ? m.membership_import_complete() : progressLabel}</span>
          </h2>
          <p className="m-0 text-xs text-muted-foreground">{m.membership_import_result_tier({ tier: batch.tierName })}</p>
        </div>
        {!done ? <Button disabled={running} onClick={resume}>{running ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}{running ? m.membership_import_running() : m.membership_import_resume()}</Button> : null}
      </div>
      <p className="m-0 text-xs tabular-nums text-muted-foreground">{m.membership_import_result_counts({ granted: formatNumber(batch.grantedRows, locale), skipped: formatNumber(batch.problemRows, locale) })}</p>
      {!done ? <Progress value={percentage} aria-valuenow={percentage} aria-valuetext={progressLabel} aria-label={m.membership_import_running()}
        className="h-1 rounded-sm bg-border [&_[data-slot=progress-indicator]]:bg-foreground-secondary motion-reduce:[&_[data-slot=progress-indicator]]:transition-none" /> : null}
    </div>
    {!done && !running ? <p className="m-0 text-xs leading-5 text-muted-foreground">{m.membership_import_resume_help()}</p> : null}
    <MembershipImportRows key={batch.id} rows={batch.items.map(item => ({ ...item, ...(item.grantedExpiresAt ? { projectedExpiresAt: item.grantedExpiresAt } : {}) }))} result />
  </section>
}
