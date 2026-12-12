/** Hosts the current script beside its stage conversation and scopes local selection chat. */
import { useExpandedEscape } from '../../../../hooks/use-expanded-escape'
import { Maximize2, Minimize2, PanelRightClose } from 'lucide-react'
import type { StoryDocument } from '@mina/contracts/modules/series/story-document'
import type { ScriptBatch, ScriptBatchOutlineEntry } from '@mina/contracts/modules/series/script-batch'
import { Button } from '@mina/ui/components/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@mina/ui/components/select'

import { useMessages } from '../../../../app/i18n-provider'
import { useScriptPreviewStore } from '../../store/script-preview'
import { DocumentPanel } from './DocumentPanel'

interface ScriptPreviewPanelProps {
  pinned?: boolean
  selectionEnabled?: boolean
  /** Which document the switcher currently shows. */
  activeDocumentId?: string | undefined
  document: StoryDocument | undefined
  /**
   * Everything this stage has produced. The panel owns switching
   * between them: it is the surface showing a document, so hiding the
   * switch behind a card that disappears when the panel opens left the
   * reader with no way to change documents without closing the panel.
   */
  documents?: readonly { id: string; meta: string; title: string }[]
  onSelectDocument?: ((id: string) => void) | undefined
  preview?: ScriptBatch | undefined
  revisionPreview?: {
    content: string
    id: string
    label: string
    outline: readonly ScriptBatchOutlineEntry[]
    version: number
  } | undefined
  masterOutline?: readonly ScriptBatchOutlineEntry[]
  generatingLabel?: string
  /** Names the document; an episode's script is not the master script. */
  heading?: string
  isGenerating?: boolean
  isSaving?: boolean
  onReload(): void
  onSave(content: string, expectedVersion: number): void | Promise<{ version: number }>
  onSubmitSelectionInstruction(
    instruction: string,
    selection: { end: number; start: number; version: number },
    threadId: string,
  ): Promise<void>
  projectId: string
  isSelectionSubmitting?: boolean
  masterReadOnly?: boolean
  saveConflict?: boolean
}

const panelClassName = 'flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-border bg-background'

/**
 * The script beside the conversation: opened from the artifact card,
 * sized by the stage's own gutter. An editable document gets a local
 * selection popover; the stage's large composer remains whole-document.
 */
export function ScriptPreviewPanel({
  pinned = false,
  selectionEnabled = true,
  activeDocumentId,
  document,
  documents = [],
  onSelectDocument,
  generatingLabel,
  heading,
  isGenerating,
  isSaving,
  isSelectionSubmitting,
  masterReadOnly = false,
  masterOutline = [],
  onReload,
  onSave,
  onSubmitSelectionInstruction,
  preview,
  projectId,
  revisionPreview,
  saveConflict,
}: ScriptPreviewPanelProps) {
  const m = useMessages()
  const expanded = useScriptPreviewStore((state) => state.expanded)
  const setExpanded = useScriptPreviewStore((state) => state.setExpanded)
  const setOpen = useScriptPreviewStore((state) => state.setOpen)
  useExpandedEscape(expanded && !pinned, () => setExpanded(false))

  const displayedDocument = preview?.document
    ?? (revisionPreview
      ? { content: revisionPreview.content, version: revisionPreview.version }
      : document)
  const switcher = documents.length > 1 && onSelectDocument && activeDocumentId ? (
    <Select onValueChange={onSelectDocument} value={activeDocumentId}>
      <SelectTrigger aria-label={m.series_studio_outputs_title()} className="h-7 w-52 border-none bg-transparent px-1.5 font-semibold shadow-none hover:bg-accent" size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {documents.map((entry) => (
          <SelectItem key={entry.id} value={entry.id}>
            <span className="min-w-0 flex-1 truncate">{entry.title}</span>
            <span className="flex-none text-xs text-muted-foreground">{entry.meta}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ) : undefined
  const locked = preview?.status === 'locked'
  const readOnly = Boolean(revisionPreview) || locked || masterReadOnly
  const canEditCurrent = !readOnly

  return (
    <aside className={panelClassName}>
      <div className="flex min-h-0 flex-1 flex-col">
        <DocumentPanel
          key={preview?.id ?? revisionPreview?.id ?? document?.id ?? 'empty'}
          actions={pinned ? undefined : (
            /* Reading full width is its own mode: the document takes the
               stage and the composer floats over it, so an excerpt can be
               selected and revised without leaving the page. */
            <>
              <Button
                aria-label={expanded ? m.series_studio_preview_collapse() : m.series_studio_preview_expand()}
                onClick={() => setExpanded(!expanded)}
                size="icon-sm"
                variant="ghost"
              >
                {expanded
                  ? <Minimize2 aria-hidden="true" />
                  : <Maximize2 aria-hidden="true" />}
              </Button>
              <Button
                aria-label={m.series_studio_preview_close()}
                onClick={() => setOpen(false)}
                size="icon-sm"
                variant="ghost"
              >
                <PanelRightClose aria-hidden="true" />
              </Button>
            </>
          )}
          document={displayedDocument}
          {...(switcher ? { headingControl: switcher } : {})}
          {...(!revisionPreview && generatingLabel ? { generatingLabel } : {})}
          heading={preview?.label ?? revisionPreview?.label ?? heading ?? m.series_studio_script_heading()}
          {...(!revisionPreview && isGenerating ? { isGenerating } : {})}
          {...(!revisionPreview && isSaving ? { isSaving } : {})}
          {...(!revisionPreview ? { onReload } : {})}
          {...(canEditCurrent ? { onSave } : {})}
          {...(canEditCurrent ? { onSubmitSelectionInstruction } : {})}
          {...(isSelectionSubmitting ? { isSelectionSubmitting } : {})}
          outline={preview?.outline ?? revisionPreview?.outline ?? masterOutline}
          readOnly={readOnly}
          readOnlyLabel={locked
            ? m.series_studio_script_batch_locked()
            : isGenerating ? m.studio_waiting_response() : masterReadOnly
              ? m.series_studio_master_script_readonly()
              : m.series_studio_script_batch_readonly()}
          {...(selectionEnabled ? { selectionProjectId: projectId } : {})}
          {...(!revisionPreview && saveConflict ? { saveConflict } : {})}
          showOutline
          showVersion
        />
      </div>
    </aside>
  )
}
