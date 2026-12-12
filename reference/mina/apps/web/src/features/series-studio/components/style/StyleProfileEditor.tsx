import { useEffect, useRef, useState } from 'react'
import type { StyleProfile, UpsertStyleProfileRequest } from '@mina/contracts/modules/agent/style-profile'
import { Textarea } from '@mina/ui/components/textarea'

import { useMessages } from '../../../../app/i18n-provider'

import { Button } from '@mina/ui/components/button'
import { TextAssetDialog } from '../../../assets/components/TextAssetDialog'
import { Library, MessageSquare, WandSparkles } from 'lucide-react'
import { draftFrom, styleDocumentFields, type StyleDraft, type StyleDocumentView } from '../../domain/style-document'
import { styleFieldLabels } from './style-labels'
export { draftFrom, type StyleDraft } from '../../domain/style-document'

export type StyleSelection = { field: keyof StyleDraft; start: number; end: number; value: string }

const trimmedOrUndefined = (value: string): string | undefined =>
  value.trim() ? value.trim() : undefined

const upsertFromDraft = (draft: StyleDraft): UpsertStyleProfileRequest => ({
  image: {
    prompt: draft.imagePrompt.trim(),
    ...(trimmedOrUndefined(draft.imageNegative) ? { negativePrompt: draft.imageNegative.trim() } : {}),
  },
  referenceNotes: draft.referenceNotes
    .split('\n')
    .map((note) => note.trim())
    .filter(Boolean)
    .slice(0, 12),
  summary: draft.summary.trim(),
  video: {
    prompt: draft.videoPrompt.trim(),
    ...(trimmedOrUndefined(draft.videoNegative) ? { negativePrompt: draft.videoNegative.trim() } : {}),
  },
})

/**
 * The edit state of one style profile, owned by the stage so the save
 * control can sit in the panel header with the rest of the actions.
 */
export const useStyleProfileDraft = (profile: StyleProfile | undefined) => {
  const [draft, setDraft] = useState<StyleDraft | undefined>(() => profile ? draftFrom(profile) : undefined)
  // A run that rewrites the profile replaces what is on screen, unless
  // the user is mid-edit — their unsaved words win until they discard.
  const [dirty, setDirty] = useState(false)
  const [baseVersion, setBaseVersion] = useState(profile?.version ?? 1)
  const latestDraft = useRef(draft)
  latestDraft.current = draft
  useEffect(() => {
    if (!dirty) {
      setDraft(profile ? draftFrom(profile) : undefined)
      setBaseVersion(profile?.version ?? 1)
    }
  }, [dirty, profile])

  return {
    dirty,
    draft,
    request: draft ? { ...upsertFromDraft(draft), expectedVersion: baseVersion } : undefined,
    reset: () => {
      setDraft(profile ? draftFrom(profile) : undefined)
      setDirty(false)
    },
    settle: (saved?: StyleProfile, submitted?: StyleDraft) => {
      if (saved) setBaseVersion(saved.version ?? 1)
      if (submitted && JSON.stringify(latestDraft.current) !== JSON.stringify(submitted)) return
      if (saved) setDraft(draftFrom(saved))
      setDirty(false)
    },
    update: (patch: Partial<StyleDraft>) => {
      setDirty(true)
      setDraft((current) => current ? { ...current, ...patch } : current)
    },
    valid: Boolean(draft?.summary.trim() && draft.imagePrompt.trim() && draft.videoPrompt.trim()),
  }
}

/** Headings are outside native textareas, so typing, pasting and AI can only change content. */
export function StyleProfileEditor({ draft, update, disabled = false, view = 'formatted', activeField, onAssist }: {
  draft: StyleDraft
  disabled?: boolean
  view?: StyleDocumentView
  activeField?: keyof StyleDraft | undefined
  onAssist?: (selection: StyleSelection, mode: 'discuss' | 'rewrite') => void
  update(patch: Partial<StyleDraft>): void
}) {
  const m = useMessages(), labels = styleFieldLabels(m)
  const [selection, setSelection] = useState<StyleSelection>()
  const [savingField, setSavingField] = useState<'imagePrompt' | 'videoPrompt'>()
  useEffect(() => setSelection(undefined), [disabled, view])
  const combined = view === 'combined'
  return <><fieldset disabled={disabled} data-testid="style-document-editor" data-view={view}
    className={combined ? 'min-w-0 rounded-md border border-border bg-background px-5 py-2' : 'grid min-w-0 gap-1'}>
    {styleDocumentFields.map(field => {
      const optional = field === 'imageNegative' || field === 'videoNegative' || field === 'referenceNotes'
      const subordinate = field === 'imageNegative' || field === 'videoNegative'
      const selected = selection?.field === field && !disabled ? selection : undefined
      return <section key={field} data-style-section={field} data-active={activeField === field || undefined}
        className={`group min-w-0 ${combined ? 'py-3' : subordinate ? 'pb-3' : 'py-3'} ${!combined && (field === 'summary' || subordinate) ? 'border-b border-border/70' : ''} ${activeField === field ? 'bg-accent/30' : ''}`}>
        <div className={`mb-1 flex flex-wrap items-center justify-between gap-2 ${subordinate && !combined ? 'min-h-6' : 'min-h-8'}`}>
          <h3 id={`style-heading-${field}`} className={combined ? 'select-none font-mono text-sm font-medium' : subordinate ? 'select-none text-xs font-medium text-muted-foreground' : 'select-none text-sm font-semibold'}>
            {combined ? '## ' : ''}{labels[field]}
          </h3>
          {(field === 'imagePrompt' || field === 'videoPrompt') && draft[field].trim() ? <Button type="button" size="xs" variant="ghost" onClick={() => setSavingField(field)}><Library aria-hidden />{m.assets_text_save_style()}</Button> : null}
          {selected ? <div role="toolbar" aria-label={m.studio_style_selection_actions()} data-testid="style-selection-toolbar"
            className="flex shrink-0 items-center gap-0.5 rounded-md border border-border bg-background p-0.5 shadow-sm" onMouseDown={event => event.preventDefault()}>
            <Button size="xs" variant="ghost" onClick={() => { onAssist?.(selected, 'discuss'); setSelection(undefined) }}><MessageSquare aria-hidden className="size-3.5" />{m.script_workbench_selection_mode_ask()}</Button>
            <Button size="xs" variant="ghost" onClick={() => { onAssist?.(selected, 'rewrite'); setSelection(undefined) }}><WandSparkles aria-hidden className="size-3.5" />{m.script_workbench_selection_mode_edit()}</Button>
          </div> : null}
        </div>
        <Textarea aria-labelledby={`style-heading-${field}`} data-style-field={field} value={draft[field]}
          placeholder={optional ? m.studio_style_optional_content() : undefined}
          className={`w-full resize-none rounded-sm bg-transparent text-sm leading-7 selection:bg-primary/20 selection:text-foreground hover:bg-muted/30 focus-visible:border-border focus-visible:bg-background focus-visible:ring-0 ${combined ? 'min-h-8 px-0 py-0 font-mono' : optional ? 'min-h-8 px-2 py-1 text-muted-foreground' : 'min-h-12 px-2 py-1'}`}
          onChange={event => { update({ [field]: event.target.value }); setSelection(undefined) }}
          onBlur={() => setSelection(undefined)} onScroll={() => setSelection(undefined)}
          onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); setSelection(undefined) } }}
          onSelect={event => {
            const element = event.currentTarget
            setSelection(!disabled && document.activeElement === element && element.selectionEnd > element.selectionStart
              ? { field, start: element.selectionStart, end: element.selectionEnd, value: element.value } : undefined)
          }} />
      </section>
    })}
  </fieldset>
    {savingField ? <TextAssetDialog name={labels[savingField]} content={draft[savingField]} presetTag={savingField === 'imagePrompt' ? 'image_style' : 'video_style'} onClose={() => setSavingField(undefined)} /> : null}
  </>
}
