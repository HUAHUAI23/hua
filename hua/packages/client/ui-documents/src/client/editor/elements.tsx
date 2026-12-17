/** Plate element renderers for protocol and markdown document blocks. */
import { createContext, useContext } from 'react'
import { PlateElement, type PlateElementProps } from 'platejs/react'
import styles from '../documents.module.css'

/** Context values supplied by `DocumentPlateEditor` to custom Plate elements. */
export interface DocumentEditorElementContextValue {
  readonly placeholder?: string | undefined
  readonly recordKindLabels: Readonly<Record<string, string>>
}

/** Shared context carrying placeholder copy and localized protocol record labels. */
export const DocumentEditorElementContext = createContext<DocumentEditorElementContextValue>({
  recordKindLabels: {},
})

const readString = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback)
const readScalar = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')

function headingClassName(level: number): string {
  if (level <= 1) return styles.plateHeading1 ?? ''
  if (level === 2) return styles.plateHeading2 ?? ''
  if (level === 3) return styles.plateHeading3 ?? ''
  return styles.plateHeadingSmall ?? ''
}

/** Section heading element with non-editable `[sec_*]` anchor badge. */
export function ScriptSectionElement(props: PlateElementProps) {
  const level = Math.min(Math.max(Number(props.element.level ?? 2), 1), 6)
  return (
    <PlateElement {...props} className={`${styles.plateSection ?? ''} ${headingClassName(level)}`.trim()}>
      {props.children}
      <span className={styles.plateSectionAnchor} contentEditable={false}>
        {readString(props.element.sectionId)}
      </span>
    </PlateElement>
  )
}

/** Protocol record card (`#char`, `#seq`, `#ep`, `#thread`, `#state`). */
export function ScriptRecordElement(props: PlateElementProps) {
  const { recordKindLabels } = useContext(DocumentEditorElementContext)
  const kind = readString(props.element.kind, 'seq')
  const recordId = readString(props.element.recordId)
  return (
    <PlateElement {...props} className={styles.plateRecord ?? ''}>
      <div className={styles.plateRecordHeader} contentEditable={false}>
        <span className={styles.plateRecordKind}>{recordKindLabels[kind] ?? kind}</span>
        <span className={styles.plateRecordNo}>{readScalar(props.element.no)}</span>
        {recordId ? (
          <span className={styles.plateRecordId}>{recordId}</span>
        ) : null}
      </div>
      <div className={styles.plateRecordBody}>{props.children}</div>
    </PlateElement>
  )
}

/** Metadata block container rendering `key: value` entries. */
export function ScriptMetaElement(props: PlateElementProps) {
  return (
    <PlateElement {...props} className={styles.plateMeta ?? ''}>
      {props.children}
    </PlateElement>
  )
}

/** Single editable `key: value` metadata row. */
export function ScriptMetaEntryElement(props: PlateElementProps) {
  return (
    <PlateElement {...props} className={styles.plateMetaEntry ?? ''}>
      <span className={styles.plateMetaKey} contentEditable={false}>
        {readString(props.element.metaKey)}
      </span>
      <span>{props.children}</span>
    </PlateElement>
  )
}

/** Inline void protocol marker badge. */
export function ScriptMarkerElement(props: PlateElementProps) {
  const markerKey = readString(props.element.markerKey)
  const markerValue = readString(props.element.markerValue)
  return (
    <PlateElement {...props} className={styles.plateMarker ?? ''}>
      <span className={styles.plateMarkerBadge} contentEditable={false}>
        {markerKey}
        {markerValue ? ` · ${markerValue}` : ''}
      </span>
      {props.children}
    </PlateElement>
  )
}

/** Paragraph element showing an optional placeholder when empty. */
export function ScriptParagraphElement(props: PlateElementProps) {
  const { placeholder } = useContext(DocumentEditorElementContext)
  const empty = props.element.children.every(child => 'text' in child && child.text === '')
  return (
    <PlateElement {...props} className={styles.plateParagraph ?? ''}>
      {placeholder && empty && !props.element.listStyleType ? (
        <span
          contentEditable={false}
          data-script-placeholder="true"
          className={styles.platePlaceholder}
        >
          {placeholder}
        </span>
      ) : null}
      {props.children}
    </PlateElement>
  )
}

/** Markdown heading element (`h1`–`h6`). */
export function ScriptHeadingElement(props: PlateElementProps) {
  const level = Math.min(Math.max(Number(props.element.type.slice(1)) || 2, 1), 6)
  const tag = (`h${level}`) as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
  return <PlateElement {...props} as={tag} className={headingClassName(level)} />
}

/** Markdown blockquote element. */
export function ScriptQuoteElement(props: PlateElementProps) {
  return <PlateElement {...props} as="blockquote" className={styles.plateQuote ?? ''} />
}
