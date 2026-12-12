import { TextDecoder } from 'node:util'
import { extractText, getDocumentProxy } from 'unpdf'
import WordExtractor from 'word-extractor'
import { fromBuffer } from 'yauzl'
import { DOCUMENT_MAX_BYTES, DOCUMENT_MAX_TEXT, isTextDocument, type ExtractedDocument } from '@mina/contracts/modules/media/document-text'
import { HttpError } from '../http/http-error'

const fail = (code: string, message: string) => new HttpError(422, code, { fallbackMessage: message })

// Inspect the archive before WordExtractor inflates XML or embedded resources.
const checkWordArchive = (buffer: Buffer) => new Promise<void>((resolve, reject) => {
  fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
    if (error || !zip) { reject(error); return }
    let bytes = 0, entries = 0
    zip.on('error', reject)
    zip.on('end', resolve)
    zip.on('entry', entry => {
      bytes += entry.uncompressedSize
      if (++entries > 2000 || bytes > 24 * 1024 * 1024 || entry.isEncrypted()) {
        zip.close()
        reject(fail('ATTACHMENT_WORD_LIMIT', 'Word 文件已加密或解压后过大，请另存为较小的文档。'))
      } else zip.readEntry()
    })
    zip.readEntry()
  })
})

export async function extractDocumentText(body: Uint8Array, name: string, mimeType: string): Promise<ExtractedDocument> {
  if (body.byteLength > DOCUMENT_MAX_BYTES) throw fail('ATTACHMENT_TOO_LARGE', '单个附件不能超过 8 MB。')
  const extension = name.toLowerCase().split('.').pop()
  let text: string, pages: number | undefined
  try {
    if (extension === 'pdf' || mimeType === 'application/pdf') {
      const pdf = await getDocumentProxy(new Uint8Array(body))
      try {
        if (pdf.numPages > 200) throw fail('ATTACHMENT_PAGE_LIMIT', 'PDF 不能超过 200 页，请拆分后上传。')
        pages = pdf.numPages
        const result = await extractText(pdf, { mergePages: false })
        if (result.text.some(page => !page.trim())) throw fail('ATTACHMENT_OCR_REQUIRED', 'PDF 中有无法提取文字的页面，请先进行 OCR 或删除空白页后上传。')
        text = result.text.join('\n\n')
      } finally { await pdf.loadingTask.destroy() }
    } else if (extension === 'doc' || extension === 'docx' || mimeType === 'application/msword' || mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      const buffer = Buffer.from(body)
      if (buffer[0] === 0x50 && buffer[1] === 0x4b) await checkWordArchive(buffer)
      const document = await new WordExtractor().extract(buffer)
      text = [document.getBody(), document.getFootnotes(), document.getEndnotes(), document.getHeaders(), document.getTextboxes()].filter(Boolean).join('\n\n')
    } else if (isTextDocument(name, mimeType)) {
      const encoding = body[0] === 0xff && body[1] === 0xfe ? 'utf-16le' : body[0] === 0xfe && body[1] === 0xff ? 'utf-16be' : 'utf-8'
      text = new TextDecoder(encoding, { fatal: true }).decode(body)
      if (text.includes('\0')) throw new Error('Binary text')
    } else throw fail('ATTACHMENT_UNSUPPORTED', '支持 PDF、Word、TXT 和 Markdown 文件。')
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw fail('ATTACHMENT_PARSE_FAILED', '无法读取文件。请解除文档密码，或另存为 PDF、DOCX、UTF-8 TXT 后重试；扫描件需先进行 OCR。')
  }
  text = text.trim()
  if (!text) throw fail('ATTACHMENT_EMPTY', '文件没有可读取的文字；扫描件请先进行 OCR。')
  if (text.length > DOCUMENT_MAX_TEXT) throw fail('ATTACHMENT_TEXT_LIMIT', '单个文件文字不能超过 12 万字符，请拆分后上传。')
  return { text, ...(pages ? { pages } : {}) }
}
