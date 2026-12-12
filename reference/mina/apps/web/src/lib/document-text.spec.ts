import { describe, expect, test } from 'bun:test'
import { strToU8, zipSync } from 'fflate'

import {
  DocumentReadError,
  documentKindForFile,
  readDocumentFile,
  readWordDocumentText,
  wordDocumentXmlToText,
} from './document-text'

/** A one-entry ZIP, so the reader is exercised on a real archive layout. */
const buildZip = (name: string, content: string, options: { compress?: boolean } = {}): ArrayBuffer => {
  const zip = zipSync({ [name]: strToU8(content) }, { level: options.compress === false ? 0 : 9 })
  return zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer
}

const documentXml = (paragraphs: string[]): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="x"><w:body>${paragraphs.join('')}</w:body></w:document>`

describe('wordDocumentXmlToText', () => {
  test('keeps one line per paragraph and decodes entities', () => {
    const xml = documentXml([
      '<w:p><w:r><w:t>第 1 集</w:t></w:r></w:p>',
      '<w:p><w:pPr/><w:r><w:t xml:space="preserve">阿岚 &amp; 小舟</w:t></w:r></w:p>',
    ])

    expect(wordDocumentXmlToText(xml)).toBe('第 1 集\n阿岚 & 小舟')
  })

  test('turns tabs and breaks into their characters and drops empty runs of paragraphs', () => {
    const xml = documentXml([
      '<w:p><w:r><w:t>场景</w:t><w:tab/><w:t>日 / 内</w:t></w:r></w:p>',
      '<w:p/>',
      '<w:p/>',
      '<w:p/>',
      '<w:p><w:r><w:t>阿岚：</w:t><w:br/><w:t>你来了。</w:t></w:r></w:p>',
    ])

    expect(wordDocumentXmlToText(xml)).toBe('场景\t日 / 内\n\n阿岚：\n你来了。')
  })

  test('ignores formatting, comments and revision metadata', () => {
    const xml = documentXml([
      '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>标题</w:t></w:r>'
      + '<w:commentRangeStart w:id="1"/><w:del><w:r><w:delText>删掉的台词</w:delText></w:r></w:del></w:p>',
    ])

    expect(wordDocumentXmlToText(xml)).toBe('标题')
  })
})

describe('readWordDocumentText', () => {
  test('reads the main document part out of a deflated archive', () => {
    const zip = buildZip('word/document.xml', documentXml(['<w:p><w:r><w:t>海边的清晨。</w:t></w:r></w:p>']))

    expect(readWordDocumentText(zip)).toBe('海边的清晨。')
  })

  test('reads a stored (uncompressed) archive entry', () => {
    const zip = buildZip(
      'word/document.xml',
      documentXml(['<w:p><w:r><w:t>没有压缩。</w:t></w:r></w:p>']),
      { compress: false },
    )

    expect(readWordDocumentText(zip)).toBe('没有压缩。')
  })

  test('rejects an archive that is not a Word document, and anything that is not one', () => {
    // The message carries the reason the dialog branches on.
    expect(() => readWordDocumentText(buildZip('notes/readme.txt', 'plain')))
      .toThrow('Document could not be read: unsupported')
    expect(() => readWordDocumentText(new TextEncoder().encode('not a zip at all').buffer as ArrayBuffer))
      .toThrow('Document could not be read: unsupported')
  })
})

describe('readDocumentFile', () => {
  test('reads text and markdown directly', async () => {
    const text = new File(['第 1 集'], 'script.txt', { type: 'text/plain' })
    const markdown = new File(['# 第 1 集'], 'script.md', { type: '' })

    expect(await readDocumentFile(text)).toEqual({ kind: 'text', text: '第 1 集' })
    expect(await readDocumentFile(markdown)).toEqual({ kind: 'markdown', text: '# 第 1 集' })
  })

  test('reads a Word file through the archive reader', async () => {
    const zip = buildZip('word/document.xml', documentXml(['<w:p><w:r><w:t>来自 Word。</w:t></w:r></w:p>']))
    const file = new File([zip], 'script.docx', { type: '' })

    expect(await readDocumentFile(file)).toEqual({ kind: 'word', text: '来自 Word。' })
  })

  test('refuses any other file kind instead of decoding it as text', async () => {
    const legacy = new File(['binary'], 'script.doc', { type: 'application/msword' })

    const failure = await readDocumentFile(legacy).catch((error: unknown) => error)

    expect(documentKindForFile(legacy)).toBeUndefined()
    expect(failure instanceof DocumentReadError && failure.reason).toBe('unsupported')
  })
})
