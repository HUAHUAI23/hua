import { createHash } from 'node:crypto'
import { MembershipImportExecuteSchema, type MembershipImportBatch, type MembershipImportExecute, type MembershipImportPreview } from '@mina/contracts/modules/growth'

import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { importNotFound, importTierNotFound } from './membership-import.errors'
import { planAdminMembershipGrant } from './membership-entitlement'
import { inspectMembershipWorkbook, parseMembershipWorkbook } from './membership-import.parser'
import { accountIssue, type MembershipImportRepository } from './membership-import.repository'

export class MembershipImportService {
  constructor(private readonly repository: MembershipImportRepository, private readonly forget: (accountId: string) => void, private readonly now = () => new Date()) {}

  async inspect(actor: AuthActor, file: File) {
    assertAdmin(actor)
    return { worksheets: await inspectMembershipWorkbook(new Uint8Array(await file.arrayBuffer())) }
  }

  async preview(actor: AuthActor, file: File, tierId: string, worksheet?: string): Promise<MembershipImportPreview> {
    assertAdmin(actor)
    if (!file.name.toLowerCase().endsWith('.xlsx')) throw new HttpError(422, 'MEMBERSHIP_IMPORT_INVALID', { fallbackMessage: 'Only .xlsx workbooks are accepted.', messageKey: 'api_error_membership_import_invalid' })
    if (!await this.repository.tier(tierId)) throw importTierNotFound()
    const parsed = await parseMembershipWorkbook(new Uint8Array(await file.arrayBuffer()), worksheet)
    const counts = new Map<string, number>()
    for (const row of parsed.rows) counts.set(row.phone, (counts.get(row.phone) ?? 0) + 1)
    const accounts = await this.repository.match(parsed.rows.filter(row => !row.issue).map(row => row.phone))
    const now = this.now()
    const rows = parsed.rows.map(row => {
      if (row.issue) return row
      if ((counts.get(row.phone) ?? 0) > 1) return { ...row, issue: 'duplicate' as const }
      const matches = accounts.filter(account => account.phone === row.phone)
      const issue = accountIssue(matches)
      const account = matches[0]
      const base = { ...row, ...(issue ? { issue } : {}), ...(account ? {
        ...(account.displayName ? { userDisplayName: account.displayName } : {}),
        currentTierName: account.tierName,
        ...(account.tierId ? { currentExpiresAt: account.expiresAt?.toISOString() ?? null } : {}),
      } : {}) }
      if (issue || row.months === null) return base
      const outcome = planAdminMembershipGrant(now, { tierId: account!.tierId, endsAt: account!.expiresAt }, row.months)
      return { ...base, ...(outcome ? { projectedExpiresAt: outcome.endsAt.toISOString() } : {}) }
    })
    return { worksheet: parsed.worksheet, worksheets: parsed.worksheets, tierId, rows, readyRows: rows.filter(row => !row.issue).length }
  }

  async create(actor: AuthActor, raw: MembershipImportExecute): Promise<MembershipImportBatch> {
    assertAdmin(actor)
    const input = MembershipImportExecuteSchema.parse(raw)
    input.rows.sort((a, b) => a.rowNumber - b.rowNumber)
    const hash = createHash('sha256').update(JSON.stringify({ tierId: input.tierId, rows: input.rows })).digest('hex')
    const id = await this.repository.create(actor.userId, input, hash)
    return this.get(actor, id)
  }

  async get(actor: AuthActor, id: string): Promise<MembershipImportBatch> {
    assertAdmin(actor)
    const batch = await this.repository.get(id)
    if (!batch) throw importNotFound()
    return batch
  }

  async run(actor: AuthActor, id: string): Promise<MembershipImportBatch> {
    assertAdmin(actor)
    const changed = await this.repository.run(id)
    for (const accountId of changed) this.forget(accountId)
    return this.get(actor, id)
  }

  list(actor: AuthActor, cursor?: string) { assertAdmin(actor); return this.repository.list(cursor) }
}
