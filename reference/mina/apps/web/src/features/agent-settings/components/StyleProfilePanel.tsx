import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { UpsertStyleProfileRequest } from '@mina/contracts/modules/agent/style-profile'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import { Loader2 } from 'lucide-react'
import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import {
  deleteStyleProfile,
  getStyleProfile,
  putStyleProfile,
} from '../api/agent-settings.client'
import { styleProfileKeys } from '../api/style-profile-keys'

interface StyleProfilePanelProps {
  className?: string
  compact?: boolean
  scope: AssetScope
}

interface StyleProfileDraft {
  imageNegativePrompt: string
  imagePrompt: string
  referenceNotes: string
  sourceText: string
  summary: string
  videoNegativePrompt: string
  videoPrompt: string
}

const emptyStyleDraft: StyleProfileDraft = {
  imageNegativePrompt: '',
  imagePrompt: '',
  referenceNotes: '',
  sourceText: '',
  summary: '',
  videoNegativePrompt: '',
  videoPrompt: '',
}

const styleProfileToDraft = (style: NonNullable<Awaited<ReturnType<typeof getStyleProfile>>['item']>): StyleProfileDraft => ({
  imageNegativePrompt: style.image.negativePrompt ?? '',
  imagePrompt: style.image.prompt,
  referenceNotes: style.referenceNotes.join('\n'),
  sourceText: style.sourceText ?? '',
  summary: style.summary,
  videoNegativePrompt: style.video.negativePrompt ?? '',
  videoPrompt: style.video.prompt,
})

const draftToStyleInput = (draft: StyleProfileDraft): UpsertStyleProfileRequest => {
  const sourceText = draft.sourceText.trim()
  return {
    image: {
      ...(draft.imageNegativePrompt.trim() ? { negativePrompt: draft.imageNegativePrompt.trim() } : {}),
      prompt: draft.imagePrompt.trim(),
    },
    referenceNotes: draft.referenceNotes
      .split('\n')
      .map((note) => note.trim())
      .filter(Boolean)
      .slice(0, 12),
    ...(sourceText ? { sourceText } : {}),
    summary: draft.summary.trim(),
    video: {
      ...(draft.videoNegativePrompt.trim() ? { negativePrompt: draft.videoNegativePrompt.trim() } : {}),
      prompt: draft.videoPrompt.trim(),
    },
  }
}

const normalizeDraft = (draft: StyleProfileDraft): StyleProfileDraft => ({
  imageNegativePrompt: draft.imageNegativePrompt.trim(),
  imagePrompt: draft.imagePrompt.trim(),
  referenceNotes: draft.referenceNotes
    .split('\n')
    .map((note) => note.trim())
    .filter(Boolean)
    .join('\n'),
  sourceText: draft.sourceText.trim(),
  summary: draft.summary.trim(),
  videoNegativePrompt: draft.videoNegativePrompt.trim(),
  videoPrompt: draft.videoPrompt.trim(),
})

const sameDraft = (left: StyleProfileDraft, right: StyleProfileDraft) =>
  JSON.stringify(normalizeDraft(left)) === JSON.stringify(normalizeDraft(right))

export function StyleProfilePanel({
  className,
  compact = false,
  scope,
}: StyleProfilePanelProps) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<StyleProfileDraft>(emptyStyleDraft)
  const styleQuery = useQuery({
    // Same freshness floor as the asset board beside it: the canvas keeps this panel mounted, so
    // opening it or returning to the tab is always a fresh read, with live events as the fast path.
    queryFn: async () => (await getStyleProfile(scope)).item ?? null,
    queryKey: styleProfileKeys.scope(scope),
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  })
  const style = styleQuery.data ?? null
  const persistedDraft = useMemo(() => (style ? styleProfileToDraft(style) : emptyStyleDraft), [style])

  useEffect(() => {
    if (!styleQuery.isLoading) {
      setDraft(persistedDraft)
    }
  }, [persistedDraft, styleQuery.isLoading])

  const saveMutation = useMutation({
    mutationFn: (input: UpsertStyleProfileRequest) => putStyleProfile(scope, input),
    onSuccess: (response) => {
      queryClient.setQueryData(styleProfileKeys.scope(scope), response.item ?? null)
      setDraft(response.item ? styleProfileToDraft(response.item) : emptyStyleDraft)
    },
  })
  const removeMutation = useMutation({
    mutationFn: () => deleteStyleProfile(scope),
    onSuccess: () => {
      setDraft(emptyStyleDraft)
      queryClient.setQueryData(styleProfileKeys.scope(scope), null)
      void queryClient.invalidateQueries({ queryKey: styleProfileKeys.scope(scope) })
    },
  })

  const saving = saveMutation.isPending
  const deleting = removeMutation.isPending
  const hasRequiredFields = Boolean(draft.summary.trim() && draft.imagePrompt.trim() && draft.videoPrompt.trim())
  const dirty = !sameDraft(draft, persistedDraft)
  const canSave = hasRequiredFields && dirty && !saving && !deleting

  const saveDraft = () => {
    if (!canSave) {
      return
    }
    saveMutation.mutate(draftToStyleInput(draft))
  }

  if (styleQuery.isLoading) {
    return (
      <p className="flex items-center gap-2 text-sm text-foreground-secondary" role="status">
        <Loader2 aria-hidden className="size-4 animate-spin" />
        {m.agent_settings_loading()}
      </p>
    )
  }

  return (
    <div className={cn('grid content-start gap-3', compact ? 'text-sm' : undefined, className)}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant={style ? 'secondary' : 'outline'}>
          {style ? m.agent_style_status_bound() : m.agent_style_status_empty()}
        </Badge>
        <Badge className="text-foreground-secondary" variant="outline">
          {scope.type === 'project' ? m.agent_resources_scope_project() : m.agent_resources_scope_workflow()}
        </Badge>
        <div className="ml-auto flex items-center gap-1.5">
          <Button disabled={!canSave} onClick={saveDraft} size="sm" type="button">
            {saving ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : null}
            {m.agent_style_save()}
          </Button>
          {style ? (
            <Button
              disabled={saving || deleting}
              onClick={() => removeMutation.mutate()}
              size="sm"
              type="button"
              variant="outline"
            >
              {deleting ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : null}
              {m.series_studio_style_clear_action()}
            </Button>
          ) : null}
        </div>
      </div>
      {saveMutation.isError ? (
        <p className="m-0 text-xs font-medium text-destructive">
          {getErrorMessage(saveMutation.error, m.agent_settings_save_failed())}
        </p>
      ) : null}
      <StyleProfileEditor
        disabled={saving || deleting}
        draft={draft}
        onChange={setDraft}
      />
    </div>
  )
}

function StyleProfileEditor({
  disabled,
  draft,
  onChange,
}: {
  disabled: boolean
  draft: StyleProfileDraft
  onChange(draft: StyleProfileDraft): void
}) {
  const m = useMessages()
  const updateDraft = (patch: Partial<StyleProfileDraft>) => onChange({ ...draft, ...patch })

  return (
    <div className="grid gap-3">
      <label className="grid gap-1.5 text-xs font-medium text-foreground-secondary">
        {m.agent_style_summary_label()}
        <Textarea
          className="min-h-20 text-sm"
          disabled={disabled}
          onChange={(event) => updateDraft({ summary: event.target.value })}
          value={draft.summary}
        />
      </label>
      <label className="grid gap-1.5 text-xs font-medium text-foreground-secondary">
        {m.agent_style_notes_label()}
        <Textarea
          className="min-h-16 text-sm"
          disabled={disabled}
          onChange={(event) => updateDraft({ referenceNotes: event.target.value })}
          placeholder={m.agent_style_notes_placeholder()}
          value={draft.referenceNotes}
        />
      </label>
      <StylePromptEditor
        disabled={disabled}
        negativePrompt={draft.imageNegativePrompt}
        onNegativePromptChange={(value) => updateDraft({ imageNegativePrompt: value })}
        onPromptChange={(value) => updateDraft({ imagePrompt: value })}
        prompt={draft.imagePrompt}
        title={m.agent_style_image_title()}
      />
      <StylePromptEditor
        disabled={disabled}
        negativePrompt={draft.videoNegativePrompt}
        onNegativePromptChange={(value) => updateDraft({ videoNegativePrompt: value })}
        onPromptChange={(value) => updateDraft({ videoPrompt: value })}
        prompt={draft.videoPrompt}
        title={m.agent_style_video_title()}
      />
      <label className="grid gap-1.5 text-xs font-medium text-foreground-secondary">
        {m.agent_style_source_text_label()}
        <Textarea
          className="min-h-16 text-sm"
          disabled={disabled}
          onChange={(event) => updateDraft({ sourceText: event.target.value })}
          value={draft.sourceText}
        />
      </label>
    </div>
  )
}

function StylePromptEditor({
  disabled,
  negativePrompt,
  onNegativePromptChange,
  onPromptChange,
  prompt,
  title,
}: {
  disabled: boolean
  negativePrompt: string
  onNegativePromptChange(value: string): void
  onPromptChange(value: string): void
  prompt: string
  title: string
}) {
  const m = useMessages()
  return (
    <section className="grid gap-2">
      <h3 className="m-0 text-sm font-medium text-foreground">{title}</h3>
      <label className="grid gap-1.5 text-xs font-medium text-foreground-secondary">
        {m.agent_style_prompt_label()}
        <Textarea
          className="min-h-24 font-mono text-xs leading-5"
          disabled={disabled}
          onChange={(event) => onPromptChange(event.target.value)}
          value={prompt}
        />
      </label>
      <label className="grid gap-1.5 text-xs font-medium text-foreground-secondary">
        {m.agent_style_negative_prompt_label()}
        <Textarea
          className="min-h-16 font-mono text-xs leading-5"
          disabled={disabled}
          onChange={(event) => onNegativePromptChange(event.target.value)}
          value={negativePrompt}
        />
      </label>
    </section>
  )
}
