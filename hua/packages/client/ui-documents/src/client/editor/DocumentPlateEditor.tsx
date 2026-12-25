/** Plate-based document editor shell ported from mina's `@mina/editor`. */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { toggleList } from '@platejs/list'
import { KEYS, type TRange, type Value } from 'platejs'
import { Plate, PlateContent, useEditorRef, useEditorSelector, usePlateEditor } from 'platejs/react'
import styles from '../documents.module.css'
import { DocumentEditorElementContext } from './elements.tsx'
import { DocumentEditorKit } from './kits.tsx'
import { freeMarkdownToPlate, plateToScriptMarkdown, scriptMarkdownToPlate } from './plate-value.ts'
import { insertScriptRecord, scriptCommandRange } from './transforms.ts'

/** Localized UI labels supplied to `DocumentPlateEditor`. */
export interface DocumentEditorLabels {
  readonly formatting: string
  readonly readOnly: string
  readonly bold: string
  readonly italic: string
  readonly code: string
  readonly subheading: string
  readonly bulletList: string
  readonly orderedList: string
  readonly quote: string
  readonly insert: string
  readonly recordCharacter: string
  readonly recordSequence: string
  readonly recordEpisode: string
  readonly recordKindLabels: Readonly<Record<string, string>>
}

/** Props for `DocumentPlateEditor`. */
export interface DocumentPlateEditorProps {
  readonly ariaLabel: string
  readonly content: string
  /** `protocol` parses script/storyboard sections and records; `free` preserves plain markdown. */
  readonly format: 'protocol' | 'free'
  readonly labels: DocumentEditorLabels
  readonly onChange?: (content: string) => void
  readonly placeholder?: string
  readonly readOnly?: boolean
  readonly readOnlyHint?: string
}

function FormattingToolbar({
  labels,
  readOnly,
  readOnlyHint,
}: {
  readonly labels: DocumentEditorLabels
  readonly readOnly: boolean
  readonly readOnlyHint?: string | undefined
}) {
  const editor = useEditorRef()
  const selection = useEditorSelector(state => state.selection, [])
  const first = Math.min(selection?.anchor.path[0] ?? 0, selection?.focus.path[0] ?? 0)
  const last = Math.max(selection?.anchor.path[0] ?? 0, selection?.focus.path[0] ?? 0)
  const canChangeBlock = Boolean(
    selection
    && editor.children.slice(first, last + 1).every(node =>
      [KEYS.p, ...KEYS.heading, KEYS.blockquote].includes(node.type),
    ),
  )

  const actions = [
    { key: 'bold', glyph: 'B', label: labels.bold, run: () => { editor.tf.toggleMark(KEYS.bold) }, block: false },
    { key: 'italic', glyph: 'I', label: labels.italic, run: () => { editor.tf.toggleMark(KEYS.italic) }, block: false },
    { key: 'code', glyph: '</>', label: labels.code, run: () => { editor.tf.toggleMark(KEYS.code) }, block: false },
    { key: 'subheading', glyph: 'H3', label: labels.subheading, run: () => { editor.tf.setNodes({ type: KEYS.h3 }) }, block: true },
    { key: 'bullet', glyph: '•', label: labels.bulletList, run: () => { toggleList(editor, { listStyleType: 'disc' }) }, block: true },
    { key: 'ordered', glyph: '1.', label: labels.orderedList, run: () => { toggleList(editor, { listStyleType: 'decimal' }) }, block: true },
    { key: 'quote', glyph: '“', label: labels.quote, run: () => { editor.tf.setNodes({ type: KEYS.blockquote }) }, block: true },
  ]

  return (
    <div
      role="toolbar"
      aria-label={labels.formatting}
      data-document-toolbar="formatting"
      className={styles.plateToolbar}
    >
      {actions.map(({ key, glyph, label, run, block }) => (
        <button
          key={key}
          type="button"
          className={styles.toolbarButton}
          aria-label={label}
          title={readOnly ? (readOnlyHint ?? labels.readOnly) : label}
          disabled={readOnly || (block && !canChangeBlock)}
          onMouseDown={event => { event.preventDefault() }}
          onClick={() => {
            editor.tf.focus()
            run()
          }}
        >
          {glyph}
        </button>
      ))}
      {readOnly ? (
        <span className={styles.toolbarReadOnlyHint} title={readOnlyHint}>
          {readOnlyHint ?? labels.readOnly}
        </span>
      ) : null}
    </div>
  )
}

function SlashInsertMenu({
  allowRecords,
  labels,
  onClose,
  query,
  range,
}: {
  readonly allowRecords: boolean
  readonly labels: DocumentEditorLabels
  readonly onClose: () => void
  readonly query: string
  readonly range: TRange
}) {
  const editor = useEditorRef()
  const [active, setActive] = useState(0)

  const actions = useMemo(() => {
    const items = [
      { label: labels.subheading, run: () => { editor.tf.setNodes({ type: KEYS.h3 }) } },
      { label: labels.quote, run: () => { editor.tf.setNodes({ type: KEYS.blockquote }) } },
      ...(allowRecords
        ? [
            { label: `${labels.insert} · ${labels.recordCharacter}`, run: () => { insertScriptRecord(editor, 'char') } },
            { label: `${labels.insert} · ${labels.recordSequence}`, run: () => { insertScriptRecord(editor, 'seq') } },
            { label: `${labels.insert} · ${labels.recordEpisode}`, run: () => { insertScriptRecord(editor, 'ep') } },
          ]
        : []),
    ]
    const needle = query.trim().toLowerCase()
    if (!needle) return items
    return items.filter(item => item.label.toLowerCase().includes(needle))
  }, [allowRecords, editor, labels, query])

  const execute = useCallback((run: () => void) => {
    editor.tf.delete({ at: range })
    run()
    editor.tf.focus()
    onClose()
  }, [editor, onClose, range])

  useEffect(() => {
    setActive(0)
  }, [query])

  if (actions.length === 0) return null

  return (
    <div role="menu" aria-label={labels.insert} className={styles.slashMenu}>
      {actions.map((action, index) => (
        <button
          key={action.label}
          type="button"
          role="menuitem"
          className={`${styles.slashMenuItem ?? ''} ${index === active ? (styles.slashMenuItemActive ?? '') : ''}`.trim()}
          onMouseDown={event => { event.preventDefault() }}
          onClick={() => { execute(action.run) }}
        >
          {action.label}
        </button>
      ))}
    </div>
  )
}

/**
 * Plate rich-text and protocol markdown editor shell.
 * Keeps Plate AST internal and reads/writes complete Markdown strings via `content` / `onChange`.
 * A `content` value the editor did not emit remounts it: replacing the value of a mounted
 * slate-react editor can render removed text nodes and throw.
 * @param props - Controlled markdown content, format mode, labels, and change callback.
 * @returns Rendered Plate editor shell with formatting toolbar and slash insert menu.
 */
export function DocumentPlateEditor(props: DocumentPlateEditorProps) {
  const { content, onChange } = props
  // `prop` is the last `content` seen; `shown` is the markdown the mounted editor holds.
  const [source, setSource] = useState({ prop: content, shown: content, revision: 0 })
  if (content !== source.prop) {
    setSource({
      prop: content,
      shown: content,
      revision: content === source.shown ? source.revision : source.revision + 1,
    })
  }

  const handleChange = useCallback((next: string) => {
    setSource(current => ({ ...current, shown: next }))
    onChange?.(next)
  }, [onChange])

  return <PlateEditorSession key={source.revision} {...props} onChange={handleChange} />
}

/** One Plate editor instance; `content` is read only when it mounts. */
function PlateEditorSession({
  ariaLabel,
  content,
  format,
  labels,
  onChange,
  placeholder,
  readOnly = false,
  readOnlyHint,
}: DocumentPlateEditorProps) {
  const callbacks = useRef({ onChange })
  callbacks.current = { onChange }
  const deserialize = format === 'free' ? freeMarkdownToPlate : scriptMarkdownToPlate

  const editor = usePlateEditor({
    plugins: DocumentEditorKit,
    value: () => deserialize(content),
  })

  const serializedRef = useRef(plateToScriptMarkdown(editor.children))
  const [dismissedCommand, setDismissedCommand] = useState(false)
  const [, setSelectionRevision] = useState(0)

  const handleChange = useCallback(({ value: next }: { value: Value }) => {
    const markdown = plateToScriptMarkdown(next)
    if (markdown === serializedRef.current) return
    serializedRef.current = markdown
    callbacks.current.onChange?.(markdown)
  }, [])

  const command = !readOnly ? scriptCommandRange(editor) : undefined
  useEffect(() => {
    if (!command) setDismissedCommand(false)
  }, [Boolean(command)])

  const elementContext = useMemo(() => ({
    placeholder: readOnly ? undefined : placeholder,
    recordKindLabels: labels.recordKindLabels,
  }), [labels.recordKindLabels, placeholder, readOnly])

  const handleSelectionChange = useCallback(() => {
    setSelectionRevision(current => current + 1)
  }, [])

  const handleDismissCommand = useCallback(() => {
    setDismissedCommand(true)
  }, [])

  const handleContentKeyDown = useCallback((event: ReactKeyboardEvent) => {
    if (event.key === 'Escape' && command) setDismissedCommand(true)
  }, [command])

  return (
    <DocumentEditorElementContext.Provider value={elementContext}>
      <Plate
        editor={editor}
        onValueChange={handleChange}
        onSelectionChange={handleSelectionChange}
        readOnly={readOnly}
      >
        <div className={styles.plateShell} data-testid="document-plate-editor">
          <FormattingToolbar labels={labels} readOnly={readOnly} readOnlyHint={readOnlyHint} />
          <div className={styles.plateScrollArea}>
            <PlateContent
              aria-label={ariaLabel}
              className={styles.plateContent}
              onKeyDown={handleContentKeyDown}
              {...(placeholder === undefined ? {} : { placeholder })}
            />
          </div>
          {command && !dismissedCommand ? (
            <SlashInsertMenu
              allowRecords={format === 'protocol'}
              labels={labels}
              onClose={handleDismissCommand}
              query={command.query}
              range={command.range}
            />
          ) : null}
        </div>
      </Plate>
    </DocumentEditorElementContext.Provider>
  )
}
