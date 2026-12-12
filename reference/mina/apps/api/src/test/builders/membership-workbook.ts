import { ZipArchive } from 'archiver'

/** Small OOXML fixtures exercise the real ZIP and cell parser, including sparse and hidden rows. */
export async function membershipWorkbook(sheetRows: string, extra: Record<string, string> = {}): Promise<Uint8Array> {
  const archive = new ZipArchive({ zlib: { level: 9 } })
  const chunks: Buffer[] = []
  const done = new Promise<Uint8Array>((resolve, reject) => {
    archive.on('data', chunk => chunks.push(Buffer.from(chunk)))
    archive.on('end', () => resolve(Buffer.concat(chunks)))
    archive.on('error', reject)
  })
  const files = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="Students" r:id="rId1"/><sheet name="Other" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Target="worksheets/sheet1.xml" Id="rId1"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${sheetRows}</sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Other sheet</t></is></c></row></sheetData></worksheet>',
    ...extra,
  }
  for (const [name, content] of Object.entries(files)) archive.append(content, { name })
  void archive.finalize()
  return done
}
export const membershipHeaders = '<row r="1"><c r="A1" t="inlineStr"><is><t>Other</t></is></c><c r="C1" t="inlineStr"><is><t>网站用户注册手机号</t></is></c><c r="E1" t="inlineStr"><is><t>赠送的月数</t></is></c></row>'
export const membershipRow = (row: number, phone = '13800138000', months = '3') => `<row r="${row}"><c r="C${row}" t="inlineStr"><is><t>${phone}</t></is></c><c r="E${row}"><v>${months}</v></c></row>`
