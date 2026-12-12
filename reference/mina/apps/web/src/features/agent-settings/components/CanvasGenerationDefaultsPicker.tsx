import { WorkspaceAssistantModelPicker } from './WorkspaceAssistantModelPicker'
import { useId, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AudioLines, ChevronDown, Clapperboard, Image as ImageIcon } from 'lucide-react'
import type {
  ImageGenerationDefaults,
  InheritedGenerationDefaults,
  VideoGenerationDefaults,
} from '@mina/contracts/modules/agent/generation-profile'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { FrameOptions, frameSummary } from '../../../components/form/FramePicker'
import { getGenerationProfile, getGenerationProfileLayer } from '../api/agent-settings.client'
import { generationProfileKeys } from '../api/generation-profile-keys'
import { durationChoices } from '../domain/duration-options'
import { defaultsModelName, defaultsModelValue, type GenerationLayerChoice, type InheritSource } from '../domain/generation-layer'
import {
  applyImageFramePatch,
  applyVideoFramePatch,
  createImageDefaultsForModel,
  createVideoDefaultsForModel,
  descriptorByValue,
  fieldByKey,
  imageFrameParams,
  imageResolutionValue,
  modelValue,
  supportsVideoAudio,
  videoFrameParams,
  type ModelDescriptor,
} from '../domain/generation-profile-defaults'
import { ModelChoiceSelect, useMediaModels, type MediaModels } from './ModelChoiceSelect'
import { RealPersonModeControl } from '../../media-review/components/RealPersonModeControl'
import { useRealPersonAvailability } from '../../media-review/hooks/use-media-review'
import { SettingsToggleCard } from '../../../components/settings/settings-toggle-card'

/**
 * What a canvas that does not exist yet would inherit: its project's
 * choices, otherwise the account's defaults. Unavailable saved choices remain visible.
 */
const useNewCanvasInheritance = (
  projectId: string | undefined,
  models: MediaModels,
): InheritedGenerationDefaults | undefined => {
  const projectLayer = useQuery({
    enabled: Boolean(projectId),
    queryFn: () => getGenerationProfileLayer({ id: projectId!, type: 'project' }),
    queryKey: generationProfileKeys.layer({ id: projectId ?? '', type: 'project' }),
  })
  const account = useQuery({
    enabled: !projectId,
    queryFn: async () => (await getGenerationProfile()).item,
    queryKey: generationProfileKeys.account(),
  })
  return useMemo(() => {
    if (models.loading) return undefined
    if (projectId) {
      const data = projectLayer.data
      if (!data) return undefined
      const image = data.item.imageDefaults ?? undefined
      const video = data.item.videoDefaults ?? undefined
      return {
        imageDefaults: image ?? data.inherited.imageDefaults,
        imageSource: image ? 'project' : data.inherited.imageSource,
        videoDefaults: video ?? data.inherited.videoDefaults,
        videoSource: video ? 'project' : data.inherited.videoSource,
        realPersonMode: data.item.realPersonMode ?? false,
        realPersonSource: data.item.realPersonMode === null ? 'platform' : 'project',
        shotContinuity: data.item.shotContinuity ?? data.inherited.shotContinuity,
        shotContinuitySource: data.item.shotContinuity === null ? data.inherited.shotContinuitySource : 'project',
        qualityReview: data.inherited.qualityReviewAvailable && (data.item.qualityReview ?? data.inherited.qualityReview),
        qualityReviewSource: data.item.qualityReview === null ? data.inherited.qualityReviewSource : 'project',
        qualityReviewAvailable: data.inherited.qualityReviewAvailable,
      }
    }
    const profile = account.data
    if (!profile) return undefined
    const source = profile.id ? 'account' : 'platform'
    return {
      imageDefaults: profile.imageDefaults,
      imageSource: source,
      videoDefaults: profile.videoDefaults,
      videoSource: source,
      realPersonMode: false,
      realPersonSource: 'platform',
      shotContinuity: profile.shotContinuity ?? true,
      shotContinuitySource: source,
      qualityReview: profile.qualityReview ?? true,
      qualityReviewSource: source,
      qualityReviewAvailable: true,
    }
  }, [account.data, models, projectId, projectLayer.data])
}

type Kind = 'image' | 'video'

/**
 * The new canvas's models as two property rows under its name. Naming is the
 * task, so the rows read as defaults already in place; opening one expands
 * its settings right beneath it, inside the dialog. A popover would be a
 * second overlay on top of the dialog — too tall for a real model list, and
 * it covered the very name field the dialog is for.
 */
export function CanvasGenerationDefaultsPicker({
  assistant = true,
  disabled = false,
  hint,
  onChange,
  projectId,
  realPersonRow = true,
  value,
}: {
  /** Whether the canvas assistant's model is offered too; a caller with its own model choice leaves it out. */
  assistant?: boolean
  disabled?: boolean
  /** The line beneath the rows; a new canvas's by default. */
  hint?: string
  onChange(next: GenerationLayerChoice): void
  projectId?: string | undefined
  /** Whether real-person mode is a row here; a caller that shows it on its own leaves it out. */
  realPersonRow?: boolean
  value: GenerationLayerChoice
}) {
  const m = useMessages()
  const titleId = useId()
  const hintId = useId()
  const models = useMediaModels()
  const inherited = useNewCanvasInheritance(projectId, models)
  const realPersonAvailability = useRealPersonAvailability()
  const [open, setOpen] = useState<Kind>()
  // In real-person mode only models whose upstream can register media are offered for video.
  const realPerson = inherited ? value.realPersonMode ?? inherited.realPersonMode : false
  const realPersonModels = realPerson && realPersonAvailability.data?.available
    ? new Set(realPersonAvailability.data.models.map(item => modelValue(item)))
    : undefined
  const videoModels = realPersonModels ? models.video.filter(model => realPersonModels.has(modelValue(model))) : models.video
  const effectiveVideo = inherited ? value.videoDefaults ?? inherited.videoDefaults : undefined
  const videoUnsupported = realPersonModels && effectiveVideo && !realPersonModels.has(defaultsModelValue(effectiveVideo))
    ? m.real_person_model_unsupported({ model: defaultsModelName(models.all, effectiveVideo) })
    : undefined
  const toggle = (kind: Kind) => setOpen((current) => current === kind ? undefined : kind)

  return (
    <div aria-describedby={hintId} aria-labelledby={titleId} className="grid gap-1.5" role="group">
      {assistant ? <WorkspaceAssistantModelPicker projectId={projectId} disabled={disabled} value={value.assistantModel} onChange={assistantModel => onChange({ ...value, assistantModel })} /> : null}
      <span className={cn('text-xs font-medium text-foreground-secondary', assistant && 'mt-2')} id={titleId}>{m.generation_layer_new_canvas_title()}</span>
      <div className="overflow-hidden rounded-md border border-border">
        {inherited ? (
          <>
            <ImageRow
              allModels={models.all}
              disabled={disabled}
              expanded={open === 'image'}
              inherited={inherited.imageDefaults}
              inheritSource={inherited.imageSource}
              models={models.image}
              onChange={(imageDefaults) => onChange({ ...value, imageDefaults })}
              onToggle={() => toggle('image')}
              value={value.imageDefaults}
            />
            <div className="border-t border-border" />
            <VideoRow
              allModels={models.all}
              disabled={disabled}
              expanded={open === 'video'}
              inherited={inherited.videoDefaults}
              inheritSource={inherited.videoSource}
              models={videoModels}
              onChange={(videoDefaults) => onChange({ ...value, videoDefaults })}
              onToggle={() => toggle('video')}
              value={value.videoDefaults}
            />
            {videoUnsupported ? <p className="m-0 px-3 pb-2 text-xs leading-5 text-warning" role="alert">{videoUnsupported}</p> : null}
            {realPersonRow ? <><div className="border-t border-border" />
            <RealPersonModeControl
              availability={realPersonAvailability}
              disabled={disabled}
              inherited={inherited.realPersonMode}
              inheritsFromProject={inherited.realPersonSource === 'project'}
              onChange={(realPersonMode) => onChange({ ...value, realPersonMode })}
              value={value.realPersonMode}
              variant="row"
            /></> : null}
          </>
        ) : (
          <>
            <RowPlaceholder />
            <div className="border-t border-border" />
            <RowPlaceholder />
          </>
        )}
      </div>
      <p className="m-0 text-xs leading-5 text-muted-foreground" id={hintId}>{hint ?? m.generation_layer_new_canvas_hint()}</p>
    </div>
  )
}

interface RowProps<TDefaults> {
  allModels: readonly ModelDescriptor[]
  disabled: boolean
  expanded: boolean
  inherited: TDefaults
  inheritSource: InheritSource
  models: readonly ModelDescriptor[]
  onChange(next: TDefaults | null): void
  onToggle(): void
  value: TDefaults | null
}

function ImageRow({ inherited, models, onChange, value, ...row }: RowProps<ImageGenerationDefaults>) {
  const m = useMessages()
  const effective = value ?? inherited
  const model = descriptorByValue([...models], defaultsModelValue(effective))
  const frame = model?.frame
  const summary = frame ? frameSummary(frame, imageFrameParams(effective, model, frame), m) : imageResolutionValue(effective, model)
  return (
    <DefaultsRow
      {...row}
      icon={ImageIcon}
      inherited={inherited}
      kindLabel={m.generation_layer_image()}
      modelLabel={m.agent_settings_image_model()}
      models={models}
      onPickModel={(next) => onChange(next ? createImageDefaultsForModel(next, effective) : null)}
      summary={summary}
      value={value}
    >
      {model && frame ? (
        <FrameOptions
          onChange={(patch) => onChange(applyImageFramePatch(effective, frame, patch))}
          params={imageFrameParams(effective, model, frame)}
          selector={frame}
          variant="toolbar"
        />
      ) : null}
    </DefaultsRow>
  )
}

function VideoRow({ inherited, models, onChange, value, ...row }: RowProps<VideoGenerationDefaults>) {
  const m = useMessages()
  const effective = value ?? inherited
  const model = descriptorByValue([...models], defaultsModelValue(effective))
  const frame = model?.frame
  const seconds = m.agent_settings_duration_seconds({ seconds: effective.defaultDurationSeconds })
  const summary = [frame ? frameSummary(frame, videoFrameParams(effective, model, frame), m) : effective.resolution, seconds].join(' · ')
  const durations = model ? durationChoices(fieldByKey(model, 'durationSeconds')).presets : []
  return (
    <DefaultsRow
      {...row}
      icon={Clapperboard}
      inherited={inherited}
      kindLabel={m.generation_layer_video()}
      modelLabel={m.agent_settings_video_model()}
      models={models}
      onPickModel={(next) => onChange(next ? createVideoDefaultsForModel(next, effective) : null)}
      summary={summary}
      value={value}
    >
      {model && frame ? (
        <FrameOptions
          onChange={(patch) => onChange(applyVideoFramePatch(effective, frame, patch))}
          params={videoFrameParams(effective, model, frame)}
          selector={frame}
          variant="toolbar"
        />
      ) : null}
      {model && durations.length > 0 ? (
        <div className={cn(frame && 'mt-4')}>
          <div className="mb-2 text-xs font-medium text-foreground-secondary">{m.generation_layer_duration()}</div>
          <div className="grid grid-cols-5 gap-2">
            {durations.map((count) => (
              <button
                aria-pressed={effective.defaultDurationSeconds === count}
                className={cn(
                  'rounded-md border py-1.5 text-caption transition-colors',
                  effective.defaultDurationSeconds === count
                    ? 'border-accent-foreground/20 bg-accent text-accent-foreground'
                    : 'border-border bg-transparent text-foreground-secondary hover:bg-accent hover:text-accent-foreground',
                )}
                key={count}
                onClick={() => onChange({ ...effective, defaultDurationSeconds: count, params: { ...effective.params, durationSeconds: count } })}
                type="button"
              >
                {m.agent_settings_duration_seconds({ seconds: count })}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {model && supportsVideoAudio(model) ? (
        <SettingsToggleCard
          checked={effective.generateAudio ?? true}
          description={m.agent_settings_generate_audio_hint()}
          icon={AudioLines}
          label={m.agent_settings_generate_audio()}
          onCheckedChange={(generateAudio) => onChange({ ...effective, generateAudio })}
        />
      ) : null}
    </DefaultsRow>
  )
}

function RowPlaceholder() {
  return (
    <div aria-hidden="true" className="flex h-10 items-center px-3">
      <span className="h-3 w-48 animate-pulse rounded-sm bg-muted motion-reduce:animate-none" />
    </div>
  )
}

function DefaultsRow<TDefaults extends ImageGenerationDefaults | VideoGenerationDefaults>({
  allModels,
  children,
  disabled,
  expanded,
  icon: Icon,
  inherited,
  inheritSource,
  kindLabel,
  modelLabel,
  models,
  onPickModel,
  onToggle,
  summary,
  value,
}: {
  allModels: readonly ModelDescriptor[]
  children: ReactNode
  disabled: boolean
  expanded: boolean
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  inherited: TDefaults
  inheritSource: InheritSource
  kindLabel: string
  modelLabel: string
  models: readonly ModelDescriptor[]
  onPickModel(next: ModelDescriptor | null): void
  onToggle(): void
  summary: string
  value: TDefaults | null
}) {
  const m = useMessages()
  const panelId = useId()
  const following = !value
  const name = defaultsModelName(allModels, value ?? inherited)

  return (
    <>
      <button
        aria-controls={panelId}
        aria-expanded={expanded}
        aria-label={`${modelLabel}：${name} · ${summary}${following ? ` · ${m.generation_layer_chip_default()}` : ''}`}
        className={cn(
          'flex h-10 w-full min-w-0 items-center gap-2.5 px-3 text-left text-sm transition-colors',
          'hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50',
          expanded && 'bg-accent',
        )}
        disabled={disabled}
        onClick={onToggle}
        type="button"
      >
        <Icon aria-hidden className="size-4 shrink-0 text-foreground-secondary" />
        <span className="w-8 shrink-0 text-xs text-foreground-secondary">{kindLabel}</span>
        <span className="min-w-0 truncate font-medium text-foreground">{name}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{summary}</span>
        {following ? <span className="shrink-0 text-xs text-foreground-quaternary">{m.generation_layer_chip_default()}</span> : null}
        <ChevronDown aria-hidden className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-180')} />
      </button>
      {expanded ? (
        <div className="grid gap-4 border-t border-border bg-sidebar px-3 py-3" id={panelId}>
          <ModelChoiceSelect
            allModels={allModels}
            inheritSource={inheritSource}
            inherited={inherited}
            label={modelLabel}
            models={models}
            onChange={onPickModel}
            value={value}
          />
          {children ? <div>{children}</div> : null}
          {following && children ? <p className="m-0 text-xs leading-5 text-muted-foreground">{m.generation_layer_follow_edit_hint()}</p> : null}
        </div>
      ) : null}
    </>
  )
}
