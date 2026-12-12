import type {
  ImageGenerationDefaults,
  VideoGenerationDefaults,
} from '@mina/contracts/modules/agent/generation-profile'
import { AudioLines, UserRoundPlus } from 'lucide-react'
import { Input } from '@mina/ui/components/input'
import { SelectField } from '@mina/ui/components/select-field'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { FramePicker } from '../../../components/form/FramePicker'
import {
  applyImageFramePatch,
  applyVideoFramePatch,
  fieldByKey,
  imageAspectRatioOptions,
  imageAspectValue,
  imageFrameParams,
  imageResolutionKeys,
  imageResolutionValue,
  modelValue,
  optionsForField,
  supportsVideoAudio,
  type ModelDescriptor,
  type SelectOption,
  videoAspectParamKeys,
  videoAspectValue,
  videoFrameParams,
  withParam,
} from '../domain/generation-profile-defaults'
import { DurationPicker } from './DurationPicker'
import { SettingsToggleCard } from '../../../components/settings/settings-toggle-card'

function SelectOrInput({
  bare = false,
  className,
  label,
  onChange,
  options,
  type = 'text',
  value,
}: {
  bare?: boolean
  className?: string
  label: string
  onChange(value: string): void
  options?: SelectOption[]
  type?: 'number' | 'text'
  value: string
}) {
  return (
    <label className={cn('grid content-start gap-1.5 text-xs font-medium text-foreground-secondary', className)}>
      {bare ? <span className="sr-only">{label}</span> : label}
      {options && options.length > 0 ? (
        <SelectField
          aria-label={label}
          onValueChange={onChange}
          value={value}
          options={options}
        />
      ) : (
        <Input
          min={type === 'number' ? 1 : undefined}
          onChange={(event) => onChange(event.target.value)}
          type={type}
          value={value}
        />
      )}
    </label>
  )
}

/**
 * The parameters of an image default once its model is chosen: the frame
 * grid when the model describes one, plain selects otherwise. The model
 * select itself belongs to the caller, because only the caller knows
 * whether "inherit" is one of the choices.
 */
export function ImageDefaultsFields({
  bare = false,
  model,
  onChange,
  value,
}: {
  /** Inside a settings row: the row names the field, so the controls carry no label of their own. */
  bare?: boolean
  model: ModelDescriptor | undefined
  onChange(next: ImageGenerationDefaults): void
  value: ImageGenerationDefaults
}) {
  const m = useMessages()
  const resolutionKeys = imageResolutionKeys(model)
  const resolutionOptions = resolutionKeys.flatMap((key) => optionsForField(model, key))
  const aspectOptions = optionsForField(model, 'aspectRatio')
  const supportsAspectRatio = Boolean(fieldByKey(model, 'aspectRatio'))
  // Models that describe their frame get the grid; anything else keeps the
  // plain selects, which is also what a model added before this existed sees.
  const frame = model?.frame

  const updateResolution = (resolution: string) => {
    const params = withParam(value.params, resolutionKeys, resolution)
    const next = { ...value }
    if (resolutionKeys.includes('resolution')) {
      delete next.size
      onChange({ ...next, params, resolution })
      return
    }
    delete next.resolution
    if (!supportsAspectRatio) {
      delete next.aspectRatio
    }
    onChange({ ...next, params, size: resolution })
  }

  const updateAspectRatio = (aspectRatio: string) => {
    onChange({
      ...value,
      aspectRatio,
      params: supportsAspectRatio ? { ...value.params, aspectRatio } : value.params,
    })
  }

  if (frame) {
    return (
      <FramePicker
        ariaLabel={m.agent_settings_image_resolution()}
        {...(bare ? { label: '' } : {})}
        onChange={(patch) => onChange(applyImageFramePatch(value, frame, patch))}
        params={imageFrameParams(value, model, frame)}
        selector={frame}
        variant="field"
      />
    )
  }
  return (
    <>
      <SelectOrInput
        bare={bare}
        label={m.agent_settings_image_resolution()}
        onChange={updateResolution}
        options={resolutionOptions}
        value={imageResolutionValue(value, model)}
      />
      {supportsAspectRatio ? (
        <SelectOrInput
          bare={bare}
          label={m.agent_settings_image_aspect_ratio()}
          onChange={updateAspectRatio}
          options={aspectOptions.length > 0 ? aspectOptions : imageAspectRatioOptions}
          value={imageAspectValue(value, model)}
        />
      ) : null}
    </>
  )
}

interface VideoFieldProps {
  bare?: boolean
  model: ModelDescriptor | undefined
  onChange(next: VideoGenerationDefaults): void
  value: VideoGenerationDefaults
}

/** The frame of a video default: the grid when the model describes one, plain selects otherwise. */
export function VideoFrameFields({ bare = false, model, onChange, value }: VideoFieldProps) {
  const m = useMessages()
  const frame = model?.frame
  const aspectKeys = videoAspectParamKeys(model)
  const aspectOptions = aspectKeys.flatMap((key) => optionsForField(model, key))
  if (frame) {
    return (
      <FramePicker
        ariaLabel={m.agent_settings_video_resolution()}
        {...(bare ? { label: '' } : {})}
        onChange={(patch) => onChange(applyVideoFramePatch(value, frame, patch))}
        params={videoFrameParams(value, model, frame)}
        selector={frame}
        variant="field"
      />
    )
  }
  return (
    <>
      <SelectOrInput
        bare={bare}
        label={m.agent_settings_video_resolution()}
        onChange={(resolution) => onChange({ ...value, params: { ...value.params, resolution }, resolution })}
        options={optionsForField(model, 'resolution')}
        value={value.resolution}
      />
      <SelectOrInput
        bare={bare}
        label={m.agent_settings_video_aspect_ratio()}
        onChange={(aspectRatio) => onChange({
          ...value,
          aspectRatio,
          params: withParam(value.params, aspectKeys, aspectRatio),
        })}
        options={aspectOptions}
        value={videoAspectValue(value, model)}
      />
    </>
  )
}

export function VideoDurationField({ compact = false, model, onChange, value }: VideoFieldProps & { compact?: boolean }) {
  return (
    <DurationPicker
      key={model ? modelValue(model) : 'unavailable'}
      compact={compact}
      field={fieldByKey(model, 'durationSeconds')}
      disabled={!model}
      onChange={(seconds) => onChange({
        ...value,
        defaultDurationSeconds: seconds,
        params: { ...value.params, durationSeconds: seconds },
      })}
      value={value.defaultDurationSeconds}
    />
  )
}

/** The parameters of a video default once its model is chosen. */
export function VideoDefaultsFields({
  model,
  onChange,
  value,
}: {
  model: ModelDescriptor | undefined
  onChange(next: VideoGenerationDefaults): void
  value: VideoGenerationDefaults
}) {
  const m = useMessages()
  return (
    <>
      <VideoFrameFields model={model} onChange={onChange} value={value} />
      <VideoDurationField model={model} onChange={onChange} value={value} />
      {supportsVideoAudio(model) ? <SettingsToggleCard
        checked={value.generateAudio ?? true}
        description={m.agent_settings_generate_audio_hint()}
        icon={AudioLines}
        label={m.agent_settings_generate_audio()}
        onCheckedChange={(generateAudio) => onChange({ ...value, generateAudio })}
      /> : null}
      <SettingsToggleCard
        checked={value.characterImageFallback}
        description={m.agent_settings_character_fallback_hint()}
        icon={UserRoundPlus}
        label={m.agent_settings_character_fallback()}
        onCheckedChange={(characterImageFallback) => onChange({ ...value, characterImageFallback })}
      />
    </>
  )
}
