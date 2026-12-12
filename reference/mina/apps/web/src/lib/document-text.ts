/**
 * Reading a script out of the three file kinds a writer actually hands over:
 * plain text, Markdown, and a Word `.docx`.
 *
 * A `.docx` is a ZIP holding `word/document.xml`. `fflate` opens the archive —
 * zip64, stored entries and data descriptors are its problem, not ours — and
 * the WordprocessingML below is flattened here rather than by a document
 * converter: `mammoth.extractRawText` drops `<w:br/>`, and a soft line break
 * inside a paragraph is exactly where a script puts its dialogue.
 */
import { strFromU8, unzipSync } from 'fflate'


export type DocumentFileKind = 'markdown' | 'text' | 'word'

export interface DocumentFileContent {
  kind: DocumentFileKind
  text: string
}

/** Why a file could not be read, so the dialog can say which of the two it is. */
export type DocumentReadFailure = 'read_failed' | 'unsupported'

export class DocumentReadError extends Error {
  constructor(readonly reason: DocumentReadFailure) {
    super(`Document could not be read: ${reason}`)
    this.name = 'DocumentReadError'
  }
}

const WORD_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** The `accept` list for a file input; extensions first for the OS file dialog. */
export const documentFileAccept = [
  '.txt',
  '.md',
  '.markdown',
  '.docx',
  'text/plain',
  'text/markdown',
  WORD_MIME_TYPE,
].join(',')

const extensionOf = (name: string): string => {
  const index = name.lastIndexOf('.')
  return index === -1 ? '' : name.slice(index + 1).toLowerCase()
}

export const documentKindForFile = (file: File): DocumentFileKind | undefined => {
  const extension = extensionOf(file.name)
  if (extension === 'docx' || file.type === WORD_MIME_TYPE) {
    return 'word'
  }
  if (extension === 'md' || extension === 'markdown' || file.type === 'text/markdown') {
    return 'markdown'
  }
  if (extension === 'txt' || file.type === 'text/plain') {
    return 'text'
  }
  return undefined
}

/**
 * Reads a dropped or chosen file as script text. Anything that is not one of
 * the three supported kinds fails as `unsupported` rather than being decoded as
 * text, because a PDF read as UTF-8 produces plausible-looking garbage.
 */
export const readDocumentFile = async (file: File): Promise<DocumentFileContent> => {
  const kind = documentKindForFile(file)
  if (!kind) {
    throw new DocumentReadError('unsupported')
  }
  if (kind !== 'word') {
    try {
      return { kind, text: await file.text() }
    } catch {
      throw new DocumentReadError('read_failed')
    }
  }
  let buffer: ArrayBuffer
  try {
    buffer = await file.arrayBuffer()
  } catch {
    throw new DocumentReadError('read_failed')
  }
  return { kind, text: readWordDocumentText(buffer) }
}

const XML_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  quot: '"',
}

const decodeXmlEntities = (value: string): string =>
  value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    return XML_ENTITIES[entity] ?? match
  })

const PARAGRAPH_PATTERN = /<w:p(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/w:p>)/g
const RUN_PATTERN = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*>|<w:(?:br|cr)\b[^>]*>/g

/**
 * WordprocessingML to plain text. Only the pieces that carry a script survive:
 * runs of text, tabs, and line breaks, with one line per paragraph. Styling,
 * revision marks, comments and field codes are dropped on purpose — the import
 * normalizes the text afterwards anyway.
 */
export const wordDocumentXmlToText = (xml: string): string => {
  const body = /<w:body(?:\s[^>]*)?>([\s\S]*)<\/w:body>/.exec(xml)?.[1] ?? xml
  const lines: string[] = []
  for (const paragraph of body.matchAll(PARAGRAPH_PATTERN)) {
    const inner = paragraph[1] ?? ''
    let line = ''
    for (const run of inner.matchAll(RUN_PATTERN)) {
      const [tag, text] = run
      if (text !== undefined) {
        line += decodeXmlEntities(text)
      } else if (tag.startsWith('<w:tab')) {
        line += '\t'
      } else {
        line += '\n'
      }
    }
    lines.push(line.replace(/[ \t]+$/gm, ''))
  }
  // Word writes an empty paragraph for every blank line, so trailing runs of
  // them would otherwise arrive as a wall of newlines at the end of the script.
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

const DOCUMENT_ENTRY_NAME = 'word/document.xml'

/** Extracts the main document part of a `.docx` and flattens it to text. */
export const readWordDocumentText = (buffer: ArrayBuffer): string => {
  let entry: Uint8Array | undefined
  try {
    entry = unzipSync(new Uint8Array(buffer), {
      filter: (file) => file.name === DOCUMENT_ENTRY_NAME,
    })[DOCUMENT_ENTRY_NAME]
  } catch {
    // Not a readable archive, so not a `.docx` — a renamed `.doc` lands here.
    throw new DocumentReadError('unsupported')
  }
  if (!entry) {
    throw new DocumentReadError('unsupported')
  }
  return wordDocumentXmlToText(strFromU8(entry))
}
