import { fromBuffer } from 'yauzl'

import { MEMBERSHIP_IMPORT_MAX_ROWS, MEMBERSHIP_IMPORT_REQUIRED_HEADERS, type MembershipImportPreviewRow } from '@mina/contracts/modules/growth'

import { HttpError } from '../../lib/http/http-error'

const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_ARCHIVE_ENTRIES = 128
const MAX_UNCOMPRESSED_BYTES = 32 * 1024 * 1024

const invalid = (message: string) => new HttpError(422, 'MEMBERSHIP_IMPORT_INVALID', { fallbackMessage: message, messageKey: 'api_error_membership_import_invalid' })

const decodeXml = (value: string): string => value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, entity: string) => {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '\"', apos: "'" }
  if (named[entity]) return named[entity]!
  const code = entity.startsWith('#x') ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
})

const textNodes = (xml: string, tag: string): string[] => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi'))]
  .map(match => decodeXml(match[1]!.replace(/<[^>]+>/g, '')))

const attr = (tag: string, name: string): string | undefined => {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'))
  return match?.[1] ? decodeXml(match[1]) : undefined
}

const readArchive = (body: Uint8Array): Promise<Map<string, string>> => new Promise((resolve, reject) => {
  if (body.byteLength > MAX_FILE_BYTES) return reject(invalid('Workbook exceeds 8 MB.'))
  fromBuffer(Buffer.from(body), { lazyEntries: true, validateEntrySizes: true, strictFileNames: true }, (error, zip) => {
    if (error || !zip) return reject(invalid('Cannot read this workbook. Save it as .xlsx and try again.'))
    const files = new Map<string, string>()
    let entries = 0
    let bytes = 0
    let settled = false
    const fail = (reason: unknown) => { if (!settled) { settled = true; zip.close(); reject(reason instanceof HttpError ? reason : invalid('Invalid workbook structure.')) } }
    zip.on('error', fail)
    zip.on('end', () => { if (!settled) { settled = true; resolve(files) } })
    zip.on('entry', entry => {
      if (++entries > MAX_ARCHIVE_ENTRIES || entry.isEncrypted() || entry.uncompressedSize > MAX_UNCOMPRESSED_BYTES || (bytes += entry.uncompressedSize) > MAX_UNCOMPRESSED_BYTES) {
        fail(invalid('Workbook is encrypted or exceeds the archive limits.'))
        return
      }
      const relevant = /^(xl\/workbook\.xml|xl\/sharedStrings\.xml|xl\/worksheets\/sheet\d+\.xml|xl\/_rels\/workbook\.xml\.rels)$/.test(entry.fileName)
      if (!relevant) { zip.readEntry(); return }
      zip.openReadStream(entry, (streamError, stream) => {
        if (streamError || !stream) return fail(streamError)
        const chunks: Buffer[] = []
        let read = 0
        stream.on('data', chunk => { read += chunk.length; if (read > MAX_UNCOMPRESSED_BYTES) { stream.destroy(); fail(invalid('Workbook exceeds the archive limits.')) } else chunks.push(Buffer.from(chunk)) })
        stream.on('error', fail)
        stream.on('end', () => { const xml = Buffer.concat(chunks).toString('utf8'); if (/<!DOCTYPE|<!ENTITY/i.test(xml) || files.has(entry.fileName)) { fail(invalid('Invalid workbook XML.')); return }; files.set(entry.fileName, xml); zip.readEntry() })
      })
    })
    zip.readEntry()
  })
})

const parseSharedStrings = (xml: string | undefined): string[] => xml ? [...xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/gi)].map(match => textNodes(match[1]!, 't').join('')) : []

const parseSheets = (workbook: string, rels: string): Array<{ name: string; path: string }> => {
  const relationMap = new Map([...rels.matchAll(/<Relationship\b[^>]*>/gi)].flatMap(match => {
    const id = attr(match[0], 'Id'), target = attr(match[0], 'Target')
    return id && target && !attr(match[0], 'TargetMode') ? [[id, `xl/${target.replace(/^\//, '').replace(/^xl\//, '')}`] as const] : []
  }))
  return [...workbook.matchAll(/<sheet\b[^>]*>/gi)].flatMap(match => {
    const name = attr(match[0]!, 'name')
    const relation = attr(match[0]!, 'r:id') ?? attr(match[0]!, 'id')
    const path = relation ? relationMap.get(relation) : undefined
    return name && path ? [{ name, path }] : []
  })
}

const cellValue = (cell: string, sharedStrings: string[]): string => {
  const type = attr(cell, 't')
  if (type === 'inlineStr') return textNodes(cell, 't').join('')
  const value = cell.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/i)?.[1]
  if (value === undefined) return ''
  const decoded = decodeXml(value).trim()
  if (type === 's') return sharedStrings[Number(decoded)] ?? ''
  if (type && type !== 'n') return ''
  const numeric = Number(decoded)
  return Number.isSafeInteger(numeric) ? String(numeric) : decoded
}

const normalizePhone = (raw: string): string | undefined => {
  const compact = raw.trim().replace(/[\s-]/g, '')
  if (/^\+861[3-9]\d{9}$/.test(compact)) return compact
  if (/^861[3-9]\d{9}$/.test(compact)) return `+${compact}`
  if (/^1[3-9]\d{9}$/.test(compact)) return `+86${compact}`
  return undefined
}

const parseMonths = (raw: string): number | undefined => {
  const value = raw.trim()
  if (!/^\d{1,3}$/.test(value)) return undefined
  const months = Number(value)
  return Number.isSafeInteger(months) && months >= 1 && months <= 120 ? months : undefined
}

const parseSheetRows = (xml: string, sharedStrings: string[]): Array<{ rowNumber: number; values: string[]; formulas: Set<number> }> => [...xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/gi)].map(row => {
  const values: string[] = []
  const formulas = new Set<number>()
  for (const match of (row[1] ?? '').matchAll(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/gi)) {
    const cell = match[0]!
    const reference = attr(cell, 'r')
    const column = reference?.match(/^[A-Z]+/i)?.[0]
    if (!column || column.length > 3) continue
    let index = 0
    for (const char of column.toUpperCase()) index = index * 26 + char.charCodeAt(0) - 64
    if (index > 16384) continue
    if (/<f(?:\s|>|\/)/i.test(cell)) formulas.add(index - 1)
    values[index - 1] = cellValue(cell, sharedStrings).slice(0, 256)
  }
  return { rowNumber: Number(attr(row[0]!, 'r')) || 0, values, formulas }
})

export interface ParsedMembershipWorkbook {
  worksheet: string
  worksheets: string[]
  rows: MembershipImportPreviewRow[]
}

export async function inspectMembershipWorkbook(body: Uint8Array): Promise<string[]> {
  const files = await readArchive(body)
  const sheets = parseSheets(files.get('xl/workbook.xml') ?? '', files.get('xl/_rels/workbook.xml.rels') ?? '')
  if (!sheets.length) throw invalid('Workbook has no readable worksheets.')
  return sheets.map(sheet => sheet.name)
}

export async function parseMembershipWorkbook(body: Uint8Array, worksheetName?: string): Promise<ParsedMembershipWorkbook> {
  const files = await readArchive(body)
  const workbook = files.get('xl/workbook.xml')
  const rels = files.get('xl/_rels/workbook.xml.rels')
  if (!workbook || !rels) throw invalid('Workbook metadata is missing.')
  const sheets = parseSheets(workbook, rels)
  if (!sheets.length) throw invalid('Workbook has no readable worksheets.')
  const selected = worksheetName ? sheets.find(sheet => sheet.name === worksheetName) : sheets[0]
  if (!selected) throw invalid('Selected worksheet was not found.')
  if ((files.get(selected.path)?.match(/<row\b/g)?.length ?? 0) > 10000) throw invalid('Workbook has too many physical rows; remove unused formatted rows.')
  const rows = parseSheetRows(files.get(selected.path) ?? '', parseSharedStrings(files.get('xl/sharedStrings.xml')))
  if (rows[0]?.rowNumber !== 1) throw invalid('Headers must be in the first row.')
  const header = rows[0]?.values ?? []
  const phoneColumn = header.findIndex(value => value === MEMBERSHIP_IMPORT_REQUIRED_HEADERS[0])
  const monthsColumn = header.findIndex(value => value === MEMBERSHIP_IMPORT_REQUIRED_HEADERS[1])
  if (phoneColumn < 0 || monthsColumn < 0) throw invalid('Both required column headers must be present in the first row.')
  if (header.filter(value => value === MEMBERSHIP_IMPORT_REQUIRED_HEADERS[0]).length !== 1 || header.filter(value => value === MEMBERSHIP_IMPORT_REQUIRED_HEADERS[1]).length !== 1) throw invalid('Required columns must occur exactly once.')
  const dataRows = rows.slice(1).filter(row => row.formulas.size > 0 || row.values.some(value => value.trim() !== ''))
  if (dataRows.length > MEMBERSHIP_IMPORT_MAX_ROWS) throw invalid(`At most ${MEMBERSHIP_IMPORT_MAX_ROWS} nonempty rows are allowed.`)
  const parsed: MembershipImportPreviewRow[] = []
  for (let index = 0; index < dataRows.length; index += 1) {
    const row = dataRows[index]!
    const phone = normalizePhone(row.values[phoneColumn] ?? '')
    const months = parseMonths(row.values[monthsColumn] ?? '')
    const issue = row.formulas.has(phoneColumn) || row.formulas.has(monthsColumn) ? 'formula' : !phone ? 'invalid_phone' : months === undefined ? 'invalid_months' : undefined
    parsed.push({ rowNumber: row.rowNumber || index + 2, phone: phone ?? row.values[phoneColumn] ?? '', months: months ?? null, ...(issue ? { issue } : {}) })
  }
  return { worksheet: selected.name, worksheets: sheets.map(sheet => sheet.name), rows: parsed }
}
