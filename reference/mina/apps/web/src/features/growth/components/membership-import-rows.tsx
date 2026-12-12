import { useState } from 'react'
import type { MembershipImportIssue, MembershipImportPreviewRow } from '@mina/contracts/modules/growth'
import { formatDateTime, formatNumber } from '@mina/i18n'
import { Check, ChevronLeft, ChevronRight, Clock3, Download, TriangleAlert } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import type { WebMessages } from '../../../lib/i18n-messages'

type DisplayRow = MembershipImportPreviewRow & { status?: 'pending' | 'granted' | 'skipped' }
const PAGE_SIZE = 50

function issueLabel(issue: MembershipImportIssue, m: WebMessages) {
  const messages = {
    invalid_phone: m.membership_import_issue_phone, invalid_months: m.membership_import_issue_months,
    formula: m.membership_import_issue_formula, duplicate: m.membership_import_issue_duplicate,
    user_not_found: m.membership_import_issue_missing, permanent_membership: m.membership_import_issue_permanent,
    account_unavailable: m.membership_import_issue_unavailable,
  }
  return messages[issue]()
}

export function MembershipImportRows({ rows, result = false }: { rows: DisplayRow[]; result?: boolean }) {
  const { messages: m, locale } = useI18n()
  const [problemsOnly, setProblemsOnly] = useState(false)
  const [page, setPage] = useState(0)
  const issues = rows.filter(row => row.issue)
  const filtered = problemsOnly ? issues : rows
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, pages - 1)
  const date = (value: string | null | undefined) => value ? formatDateTime(value, locale) : m.membership_import_no_membership()
  const exportProblems = () => {
    const data = [[m.membership_import_row(), m.membership_import_phone_header(), m.membership_import_months_header(), m.membership_import_status()],
      ...issues.map(row => [String(row.rowNumber), row.phone, String(row.months ?? ''), issueLabel(row.issue!, m)])]
    // Quoted cells and formula neutralisation keep exported user input safe in spreadsheet apps.
    const csv = '\uFEFF' + data.map(row => row.map(value => '"' + (/^\s*[=+@-]|^[\t\r\n]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"').join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url; link.download = 'membership-import-issues.csv'; link.click(); URL.revokeObjectURL(url)
  }

  return <div className="grid min-w-0 gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <ToggleGroup type="single" size="sm" spacing={1} value={problemsOnly ? 'issues' : 'all'} aria-label={m.membership_import_row_filter()}
        className="gap-0.5 rounded-md bg-muted p-0.5"
        onValueChange={value => { if (value) { setProblemsOnly(value === 'issues'); setPage(0) } }}>
        {[{ value: 'all', label: m.membership_import_all_rows(), count: rows.length }, { value: 'issues', label: m.membership_import_problem_rows(), count: issues.length }].map(item =>
          <ToggleGroupItem key={item.value} value={item.value} aria-label={item.label}
            className="h-7 gap-2 px-2.5 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
            {item.label}<span aria-hidden="true" className="tabular-nums text-muted-foreground">{formatNumber(item.count, locale)}</span>
          </ToggleGroupItem>)}
      </ToggleGroup>
      <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={!issues.length} onClick={exportProblems}><Download aria-hidden="true" />{m.membership_import_export()}</Button>
    </div>
    <div className="min-w-0 overflow-hidden rounded-md border border-border">
      <Table>
        <TableHeader className="bg-muted">
          <TableRow>
            <TableHead className="w-20 px-3 text-xs">{m.membership_import_row()}</TableHead>
            <TableHead className="px-3 text-xs">{m.membership_import_phone_header()}</TableHead>
            <TableHead className="px-3 text-right text-xs">{m.membership_import_months_header()}</TableHead>
            <TableHead className="px-3 text-xs">{m.membership_import_current()}</TableHead>
            <TableHead className="px-3 text-xs">{result ? m.membership_import_granted_expiry() : m.membership_import_projected_expiry()}</TableHead>
            <TableHead className="px-3 text-xs">{m.membership_import_status()}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(row => <TableRow key={row.rowNumber}>
            <TableCell className="px-3 py-3 text-xs tabular-nums text-muted-foreground">{formatNumber(row.rowNumber, locale)}</TableCell>
            <TableCell className="max-w-64 px-3 py-3">
              <div className="grid gap-1"><span className="truncate tabular-nums" title={row.phone}>{row.phone}</span>
                {row.userDisplayName ? <span className="truncate text-xs text-muted-foreground" title={row.userDisplayName}>{row.userDisplayName}</span> : null}</div>
            </TableCell>
            <TableCell className="px-3 py-3 text-right tabular-nums">{row.months === null ? '—' : formatNumber(row.months, locale)}</TableCell>
            <TableCell className="px-3 py-3">
              <div className="grid gap-1"><span>{row.currentTierName ?? m.membership_import_no_membership()}</span>
                {row.currentTierName ? <span className="text-xs tabular-nums text-muted-foreground">{row.currentExpiresAt === null ? m.membership_import_permanent() : date(row.currentExpiresAt)}</span> : null}</div>
            </TableCell>
            <TableCell className="px-3 py-3 text-xs tabular-nums">{row.projectedExpiresAt ? date(row.projectedExpiresAt) : '—'}</TableCell>
            <TableCell className="min-w-36 max-w-64 whitespace-normal px-3 py-3">
              <RowStatus row={row} result={result} />
            </TableCell>
          </TableRow>)}
          {!filtered.length ? <TableRow><TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">{m.membership_import_no_rows()}</TableCell></TableRow> : null}
        </TableBody>
      </Table>
    </div>
    {pages > 1 ? <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
      <span className="mr-1 tabular-nums">{m.membership_import_page({ page: currentPage + 1, total: pages })}</span>
      <Button size="icon-sm" variant="ghost" aria-label={m.membership_import_previous()} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ChevronLeft aria-hidden="true" /></Button>
      <Button size="icon-sm" variant="ghost" aria-label={m.membership_import_next()} disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}><ChevronRight aria-hidden="true" /></Button>
    </div> : null}
  </div>
}

function RowStatus({ row, result }: { row: DisplayRow; result: boolean }) {
  const { messages: m } = useI18n()
  const pending = row.status === 'pending'
  const Icon = row.issue ? TriangleAlert : pending ? Clock3 : Check
  return <span className={cn('flex items-start gap-1.5 text-xs leading-5', row.issue ? 'text-warning' : pending ? 'text-muted-foreground' : 'text-success')}>
    <Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
    <span>{row.issue ? issueLabel(row.issue, m) : pending ? m.membership_import_pending() : result ? m.membership_import_granted() : m.membership_import_ready()}</span>
  </span>
}
