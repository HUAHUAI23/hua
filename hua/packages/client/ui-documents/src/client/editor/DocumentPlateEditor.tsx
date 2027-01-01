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
  /** Omit formatting controls for a read-only version preview. */
  readonly hideToolbar?: boolean
  /** Allows a work to restore its reading position when the editor mounts. */
  readonly scrollRef?: React.Ref<HTMLDivElement>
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
    { key: 'bold', path: 'M6 4h7a4 4 0 0 1 0 8H6zm0 8h8a4 4 0 0 1 0 8H6z', label: labels.bold, run: () => { editor.tf.toggleMark(KEYS.bold) }, block: false },
    { key: 'italic', path: 'M10 4h9M5 20h9M15 4 9 20', label: labels.italic, run: () => { editor.tf.toggleMark(KEYS.italic) }, block: false },
    { key: 'code', path: 'M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16', label: labels.code, run: () => { editor.tf.toggleMark(KEYS.code) }, block: false },
    { key: 'subheading', path: 'M3 5v14M13 5v14M3 12h10m3 1a3 2 0 1 1 3 2 3 2 0 1 1-3 2', label: labels.subheading, run: () => { editor.tf.setNodes({ type: KEYS.h3 }) }, block: true },
    { key: 'bullet', path: 'M4 6h.5M4 12h.5M4 18h.5M9 6h12M9 12h12M9 18h12', label: labels.bulletList, run: () => { toggleList(editor, { listStyleType: 'disc' }) }, block: true },
    { key: 'ordered', path: 'M3 5l2-1v5M3 15a2 2 0 1 1 3 2l-3 3h4M10 7h11M10 17h11', label: labels.orderedList, run: () => { toggleList(editor, { listStyleType: 'decimal' }) }, block: true },
    { key: 'quote', path: 'M10 6c-5 0-7 4-7 9v3h7v-7H6c0-2 2-3 4-3zm11 0c-5 0-7 4-7 9v3h7v-7h-4c0-2 2-3 4-3z', label: labels.quote, run: () => { editor.tf.setNodes({ type: KEYS.blockquote }) }, block: true },
  ]

  return (
    <div
      role="toolbar"
      aria-label={labels.formatting}
      data-document-toolbar="formatting"
      className={styles.plateToolbar}
    >
      {actions.map(({ key, path, label, run, block }) => (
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
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth={key === 'bold' ? 3 : 2} strokeLinecap="round" strokeLinejoin="round">
            <path d={path} />
          </svg>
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
  scrollRef,
  hideToolbar,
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
          {!(readOnly && hideToolbar) && <FormattingToolbar labels={labels} readOnly={readOnly} readOnlyHint={readOnlyHint} />}
          <div className={styles.plateScrollArea} ref={scrollRef}>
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
