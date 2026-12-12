import { describe, expect, mock, test } from 'bun:test'
import { Hono } from 'hono'
import { MembershipImportExecuteSchema } from '@mina/contracts/modules/growth'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import { HttpError } from '../../lib/http/http-error'
import { membershipHeaders, membershipRow, membershipWorkbook } from '../../test/builders/membership-workbook'
import { addCalendarMonths, planAdminMembershipGrant } from './membership-entitlement'
import { inspectMembershipWorkbook, parseMembershipWorkbook } from './membership-import.parser'
import { MembershipImportService } from './membership-import.service'
import type { MembershipImportRepository } from './membership-import.repository'
import { createMembershipImportRoutes } from './membership-import.routes'

const admin: AuthActor = { accountId: 'admin-account', userId: 'admin', role: 'admin' }

describe('membership grant workbook', () => {
  test('reads sparse required columns, numeric phones, scientific numeric storage and hidden rows; preserves original row numbers', async () => {
    const hidden = membershipRow(7).replace('<row r="7">', '<row r="7" hidden="1">')
    const body = await membershipWorkbook(membershipHeaders + '<row r="2"><c r="A2"/></row>' + hidden + membershipRow(9, '+86 13900139000', '1.0') + '<row r="10"><c r="C10"><v>1.3700137E10</v></c><c r="E10"><v>2</v></c></row>')
    expect(await inspectMembershipWorkbook(body)).toEqual(['Students', 'Other'])
    const parsed = await parseMembershipWorkbook(body)
    expect(parsed.rows).toEqual([
      { rowNumber: 7, phone: '+8613800138000', months: 3 },
      { rowNumber: 9, phone: '+8613900139000', months: 1 },
      { rowNumber: 10, phone: '+8613700137000', months: 2 },
    ])
  })
  test('reports individual input issues and rejects formulas even when they have cached values', async () => {
    const body = await membershipWorkbook(membershipHeaders + membershipRow(2, 'invalid') + membershipRow(3, '13800138000', '121') + membershipRow(4).replace('<v>3</v>', '<f>1+2</f><v>3</v>'))
    expect((await parseMembershipWorkbook(body)).rows.map(row => row.issue)).toEqual(['invalid_phone', 'invalid_months', 'formula'])
  })
  test('reads rich shared strings and selected sheets; refuses missing or duplicated headers', async () => {
    const body = await membershipWorkbook(membershipHeaders.replace('<is><t>网站用户注册手机号</t></is>', '<v>0</v>').replace('r="C1" t="inlineStr"', 'r="C1" t="s"') + membershipRow(2), {
      'xl/sharedStrings.xml': '<sst><si><r><t>网站用户</t></r><r><t>注册手机号</t></r></si></sst>',
    })
    expect((await parseMembershipWorkbook(body)).rows).toHaveLength(1)
    await expect(parseMembershipWorkbook(body, 'Other')).rejects.toMatchObject({ code: 'MEMBERSHIP_IMPORT_INVALID' })
    const duplicate = membershipHeaders.replace('</row>', '<c r="F1" t="inlineStr"><is><t>赠送的月数</t></is></c></row>')
    await expect(parseMembershipWorkbook(await membershipWorkbook(duplicate))).rejects.toMatchObject({ code: 'MEMBERSHIP_IMPORT_INVALID' })
  })
  test('enforces row, archive size and entity limits', async () => {
    await expect(parseMembershipWorkbook(await membershipWorkbook(membershipHeaders + Array.from({ length: 501 }, (_, index) => membershipRow(index + 2)).join('')))).rejects.toMatchObject({ code: 'MEMBERSHIP_IMPORT_INVALID' })
    await expect(parseMembershipWorkbook(new Uint8Array(8 * 1024 * 1024 + 1))).rejects.toMatchObject({ code: 'MEMBERSHIP_IMPORT_INVALID' })
    await expect(parseMembershipWorkbook(await membershipWorkbook(membershipHeaders, { 'xl/sharedStrings.xml': '<!DOCTYPE s><sst/>' }))).rejects.toMatchObject({ code: 'MEMBERSHIP_IMPORT_INVALID' })
    await expect(parseMembershipWorkbook(await membershipWorkbook(membershipHeaders, { 'xl/sharedStrings.xml': 'a'.repeat(33 * 1024 * 1024) }))).rejects.toMatchObject({ code: 'MEMBERSHIP_IMPORT_INVALID' })
  })
})

test('calendar months preserve time and clamp leap years and year boundaries', () => {
  expect(addCalendarMonths(new Date('2028-01-31T12:34:56.789Z'), 1).toISOString()).toBe('2028-02-29T12:34:56.789Z')
  expect(addCalendarMonths(new Date('2026-01-31T12:34:56.789Z'), 1).toISOString()).toBe('2026-02-28T12:34:56.789Z')
  expect(addCalendarMonths(new Date('2028-02-29T00:00:00Z'), 12).toISOString()).toBe('2029-02-28T00:00:00.000Z')
  expect(addCalendarMonths(new Date('2026-12-31T00:00:00Z'), 2).toISOString()).toBe('2027-02-28T00:00:00.000Z')
})

test('option A starts the selected tier now and extends active time, expired time and default-tier state consistently', () => {
  const now = new Date('2026-11-12T10:00:00Z')
  expect(planAdminMembershipGrant(now, { tierId: 'old', endsAt: new Date('2027-01-31T10:00:00Z') }, 1))
    .toEqual({ startsAt: now, endsAt: new Date('2027-02-28T10:00:00Z') })
  for (const current of [{ tierId: 'old', endsAt: new Date('2020-01-01') }, { tierId: null, endsAt: null }]) {
    expect(planAdminMembershipGrant(now, current, 1)).toEqual({ startsAt: now, endsAt: new Date('2026-12-12T10:00:00Z') })
  }
  expect(planAdminMembershipGrant(now, { tierId: 'old', endsAt: null }, 1)).toBeUndefined()
})

test('preview flags every duplicate and never writes; extends an active membership and skips permanent accounts', async () => {
  const match = mock(async () => [
    { phone: '+8613900139000', accountId: 'finite', displayName: 'Finite', tierId: 'old', tierName: 'Old', expiresAt: new Date('2027-01-31T10:00:00Z'), available: true },
    { phone: '+8613700137000', accountId: 'permanent', displayName: null, tierId: 'old', tierName: 'Old', expiresAt: null, available: true },
  ])
  const service = new MembershipImportService({ tier: async () => ({ id: 'pro', name: 'Pro' }), match } as unknown as MembershipImportRepository, () => {}, () => new Date('2026-11-01T00:00:00Z'))
  const body = await membershipWorkbook(membershipHeaders + membershipRow(2) + membershipRow(3) + membershipRow(4, '13900139000', '1') + membershipRow(5, '13700137000') + membershipRow(6, '13600136000'))
  const result = await service.preview(admin, new File([body], 'students.xlsx'), 'pro')
  expect(result.readyRows).toBe(1)
  expect(result.rows.map(row => row.issue)).toEqual(['duplicate', 'duplicate', undefined, 'permanent_membership', 'user_not_found'])
  expect(result.rows[2]?.projectedExpiresAt).toBe('2027-02-28T10:00:00.000Z')
  expect(match).toHaveBeenCalledTimes(1)
})

describe('administrator-only import endpoints', () => {
  const inspect = mock(async () => ({ worksheets: ['Students'] }))
  const service = { inspect } as unknown as MembershipImportService
  const accounts = { getActorForSessionToken: async (role: string) => ({ ...admin, role }) } as unknown as AccountsService
  const app = new Hono().onError((error, c) => error instanceof HttpError ? c.json({ code: error.code }, error.status) : c.json({ code: 'INTERNAL' }, 500))
    .route('/imports', createMembershipImportRoutes(service, accounts))
  test('operators and users cannot inspect, preview, create, read or execute batches', async () => {
    for (const role of ['operator', 'user']) {
      for (const [path, method] of [['inspect', 'POST'], ['preview', 'POST'], ['batches', 'POST'], ['batches', 'GET'], ['batches/batch', 'GET'], ['batches/batch/run', 'POST']] as const) {
        const response = await app.request(`/imports/${path}`, { method, headers: { Authorization: `Bearer ${role}` } })
        expect(response.status).toBe(403)
        expect(await response.json()).toEqual({ code: 'ADMIN_REQUIRED' })
      }
    }
    expect(inspect).not.toHaveBeenCalled()
  })
  test('an administrator can inspect a file and invalid execute payloads fail validation', async () => {
    const form = new FormData(); form.set('file', new File(['test'], 'students.xlsx'))
    expect((await app.request('/imports/inspect', { method: 'POST', body: form, headers: { Authorization: 'Bearer admin' } })).status).toBe(200)
    expect((await app.request('/imports/batches', { method: 'POST', body: '{}', headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/json' } })).status).toBe(400)
    expect(MembershipImportExecuteSchema.safeParse({ idempotencyKey: crypto.randomUUID(), tierId: 'pro', rows: [{ rowNumber: 2, phone: '+8613800138000', months: 1 }, { rowNumber: 2, phone: '+8613900139000', months: 1 }] }).success).toBe(false)
  })
})
