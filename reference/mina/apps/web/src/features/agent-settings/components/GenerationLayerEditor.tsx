import { useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Check, Loader2 } from 'lucide-react'
import type {
  GenerationProfileLayerResponse,
  GenerationProfileScope,
  VideoGenerationDefaults,
} from '@mina/contracts/modules/agent/generation-profile'
import { Button } from '@mina/ui/components/button'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { getGenerationProfileLayer, putGenerationProfileLayer } from '../api/agent-settings.client'
import { generationProfileKeys } from '../api/generation-profile-keys'
import { defaultsModelValue, type GenerationLayerChoice } from '../domain/generation-layer'
import {
  createImageDefaultsForModel,
  createVideoDefaultsForModel,
  descriptorByValue,
  modelValue,
  supportsVideoAudio,
} from '../domain/generation-profile-defaults'
import { useDebouncedAutoSave } from '../hooks/use-debounced-auto-save'
import { ImageDefaultsFields, VideoDurationField, VideoFrameFields } from './GenerationDefaultsFields'
import { SettingsRow, SettingsSection } from '../../../components/settings/settings-rows'
import { Switch } from '@mina/ui/components/switch'
import { ModelChoiceSelect, useMediaModels } from './ModelChoiceSelect'
import { AvailabilityNote, RealPersonModeControl } from '../../media-review/components/RealPersonModeControl'
import { useRealPersonAvailability } from '../../media-review/hooks/use-media-review'
import { ShotContinuityControl } from './ShotContinuityControl'
import { QualityReviewControl } from './QualityReviewControl'

const serializeChoice = (choice: GenerationLayerChoice): string => JSON.stringify(choice)
const choiceOf = (response: GenerationProfileLayerResponse): GenerationLayerChoice => ({
  imageDefaults: response.item.imageDefaults,
  videoDefaults: response.item.videoDefaults,
  realPersonMode: response.item.realPersonMode,
  shotContinuity: response.item.shotContinuity ?? null,
  qualityReview: response.item.qualityReview ?? null,
})

/**
 * Edits one project's or canvas's generation defaults. Each kind starts on
 * "follow", which shows the model and frame it resolves to; picking a model
 * pins it and opens its parameters, seeded from what was inherited so the
 * switch changes as little as possible. Saves as you go, like the account
 * settings this falls back to.
 */
export function GenerationLayerEditor({
  description,
  scope,
  title,
}: {
  description: ReactNode
  scope: GenerationProfileScope
  title: ReactNode
}) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const models = useMediaModels()
  const realPersonAvailability = useRealPersonAvailability()
  const layerQuery = useQuery({
    queryFn: () => getGenerationProfileLayer(scope),
    queryKey: generationProfileKeys.layer(scope),
  })
  const [draft, setDraft] = useState<GenerationLayerChoice>()
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (layerQuery.data && !draft) setDraft(choiceOf(layerQuery.data))
  }, [draft, layerQuery.data])

  const autoSave = useDebouncedAutoSave<GenerationLayerChoice, GenerationProfileLayerResponse>(draft, {
    ...(layerQuery.data ? { baselinePayload: choiceOf(layerQuery.data) } : {}),
    getLastSavedPayload: (response) => choiceOf(response),
    onSuccess: (response) => {
      queryClient.setQueryData(generationProfileKeys.layer(scope), response)
      // A project layer changes what each of its canvases resolves to.
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] === generationProfileKeys.all[0]
          && !(query.queryKey[1] === 'layer' && query.queryKey[2] === scope.type && query.queryKey[3] === scope.id),
      })
      setSaved(true)
    },
    resetKey: `${scope.type}:${scope.id}`,
    save: (choice) => putGenerationProfileLayer({ scope, ...choice }),
    serialize: serializeChoice,
  })
  useEffect(() => {
    if (autoSave.isPending) setSaved(false)
  }, [autoSave.isPending])

  if (layerQuery.isError) {
    return (
      <div className="grid gap-2" role="alert">
        <p className="m-0 text-sm text-destructive">{getErrorMessage(layerQuery.error, m.generation_layer_load_failed())}</p>
        <div><Button onClick={() => void layerQuery.refetch()} size="sm" variant="outline">{m.generation_layer_retry()}</Button></div>
      </div>
    )
  }
  // The catalog decides which pinned models still run; wait for it so a
  // pinned model is never flagged unavailable for the length of a fetch.
  if (!draft || !layerQuery.data || models.loading) {
    return (
      <p className="flex items-center gap-2 text-sm text-foreground-secondary" role="status">
        <Loader2 aria-hidden className="size-4 animate-spin" />
        {m.agent_settings_loading()}
      </p>
    )
  }
  const inherited = layerQuery.data.inherited
  // In real-person mode only models whose upstream can register media are offered for video.
  const realPerson = draft.realPersonMode ?? inherited.realPersonMode
  const realPersonModels = realPerson && realPersonAvailability.data?.available
    ? new Set(realPersonAvailability.data.models.map(item => modelValue(item)))
    : undefined
  const videoModels = realPersonModels ? models.video.filter(model => realPersonModels.has(modelValue(model))) : models.video
  const effectiveVideo = draft.videoDefaults ?? inherited.videoDefaults
  const videoUnsupported = realPersonModels && !realPersonModels.has(defaultsModelValue(effectiveVideo))
    ? m.real_person_model_unsupported({ model: descriptorByValue([...models.all], defaultsModelValue(effectiveVideo))?.displayName ?? effectiveVideo.model })
    : undefined

  const effectiveImage = draft.imageDefaults ?? inherited.imageDefaults
  const imageModel = descriptorByValue([...models.image], defaultsModelValue(effectiveImage))
  const videoModel = descriptorByValue([...videoModels], defaultsModelValue(effectiveVideo))
  // Following still shows (and lets you edit) what is inherited; an edit pins it. Said once per kind.
  const imageNote = !imageModel
    ? draft.imageDefaults ? <span className="text-warning">{m.generation_layer_unavailable_note()}</span> : undefined
    : !draft.imageDefaults ? m.generation_layer_follow_edit_hint() : undefined
  const videoNote = !videoModel
    ? draft.videoDefaults ? <span className="text-warning">{m.generation_layer_unavailable_note()}</span> : undefined
    : !draft.videoDefaults ? m.generation_layer_follow_edit_hint() : undefined
  const setVideo = (videoDefaults: VideoGenerationDefaults | null) => setDraft({ ...draft, videoDefaults })

  return (
    <div className="grid gap-4">
      <SettingsSection title={title} description={description}
        action={<SaveStatus error={autoSave.isError ? autoSave.error : undefined} pending={autoSave.isPending} saved={saved} />}>
        <SettingsRow label={m.agent_settings_image_model()} description={m.agent_settings_image_defaults_hint()}>
          <ModelChoiceSelect
            allModels={models.all}
            className="w-full"
            inheritSource={inherited.imageSource}
            inherited={inherited.imageDefaults}
            label={m.agent_settings_image_model()}
            models={models.image}
            onChange={(next) => setDraft({ ...draft, imageDefaults: next ? createImageDefaultsForModel(next, effectiveImage) : null })}
            value={draft.imageDefaults}
          />
        </SettingsRow>
        {imageModel ? <SettingsRow label={m.agent_settings_image_frame()} description={imageNote}>
          <div className="grid w-full gap-2 sm:grid-flow-col">
            <ImageDefaultsFields bare model={imageModel} onChange={(imageDefaults) => setDraft({ ...draft, imageDefaults })} value={effectiveImage} />
          </div>
        </SettingsRow> : imageNote ? <SettingsRow label={m.agent_settings_image_frame()} description={imageNote}><span /></SettingsRow> : null}

        <SettingsRow label={m.agent_settings_video_model()}
          description={unsupportedNote(m.agent_settings_video_defaults_hint(), videoUnsupported)}>
          <ModelChoiceSelect
            allModels={models.all}
            className="w-full"
            inheritSource={inherited.videoSource}
            inherited={inherited.videoDefaults}
            label={m.agent_settings_video_model()}
            models={videoModels}
            onChange={(next) => setVideo(next ? createVideoDefaultsForModel(next, effectiveVideo) : null)}
            value={draft.videoDefaults}
          />
        </SettingsRow>
        {videoModel ? <>
          <SettingsRow label={m.agent_settings_video_frame()} description={videoNote}>
            <div className="grid w-full gap-2 sm:grid-flow-col">
              <VideoFrameFields bare model={videoModel} onChange={setVideo} value={effectiveVideo} />
            </div>
          </SettingsRow>
          <SettingsRow label={m.agent_settings_default_duration()} description={m.agent_settings_duration_hint()}>
            <VideoDurationField compact model={videoModel} onChange={setVideo} value={effectiveVideo} />
          </SettingsRow>
          {supportsVideoAudio(videoModel) ? <SettingsRow inlineControl label={m.agent_settings_generate_audio()} description={m.agent_settings_generate_audio_hint()}>
            <Switch aria-label={m.agent_settings_generate_audio()} checked={effectiveVideo.generateAudio ?? true}
              onCheckedChange={(checked) => setVideo({ ...effectiveVideo, generateAudio: checked === true })} />
          </SettingsRow> : null}
          <SettingsRow inlineControl label={m.agent_settings_character_fallback()} description={m.agent_settings_character_fallback_hint()}>
            <Switch aria-label={m.agent_settings_character_fallback()} checked={effectiveVideo.characterImageFallback}
              onCheckedChange={(checked) => setVideo({ ...effectiveVideo, characterImageFallback: checked === true })} />
          </SettingsRow>
        </> : videoNote ? <SettingsRow label={m.agent_settings_video_frame()} description={videoNote}><span /></SettingsRow> : null}

        <SettingsRow inlineControl label={m.real_person_mode_title()}
          description={<span className="grid gap-1"><span>{m.real_person_mode_hint()}</span><AvailabilityNote availability={realPersonAvailability} effective={realPerson} /></span>}>
          <RealPersonModeControl
            availability={realPersonAvailability}
            inherited={inherited.realPersonMode}
            inheritsFromProject={inherited.realPersonSource === 'project'}
            onChange={(realPersonMode) => setDraft({ ...draft, realPersonMode })}
            value={draft.realPersonMode}
            variant="select"
          />
        </SettingsRow>
        <SettingsRow inlineControl label={m.shot_continuity_title()} description={m.shot_continuity_hint()}>
          <ShotContinuityControl
            inherited={inherited.shotContinuity}
            inheritsFromProject={inherited.shotContinuitySource === 'project'}
            onChange={(shotContinuity) => setDraft({ ...draft, shotContinuity })}
            value={draft.shotContinuity ?? null}
          />
        </SettingsRow>
        <SettingsRow inlineControl label={m.quality_review_switch_title()} description={m.quality_review_hint()}>
          <QualityReviewControl
            available={inherited.qualityReviewAvailable}
            inherited={inherited.qualityReview}
            inheritsFromProject={inherited.qualityReviewSource === 'project'}
            onChange={(qualityReview) => setDraft({ ...draft, qualityReview })}
            value={draft.qualityReview ?? null}
          />
        </SettingsRow>
      </SettingsSection>
      <p className="m-0 text-xs leading-5 text-muted-foreground">
        {m.generation_layer_fallback_note()}{' '}
        <Link className="text-foreground underline underline-offset-2 hover:text-foreground-secondary" to="/account/agent">
          {m.generation_layer_open_account_defaults()}
        </Link>
      </p>
    </div>
  )
}

/** A row's hint, with the reason a model cannot run in real-person mode under it. */
const unsupportedNote = (hint: string, note: string | undefined): ReactNode =>
  note ? <span className="grid gap-1"><span>{hint}</span><span className="text-warning">{note}</span></span> : hint

function SaveStatus({ error, pending, saved }: { error: unknown; pending: boolean; saved: boolean }) {
  const m = useMessages()
  if (error) {
    return <p className="m-0 shrink-0 text-xs text-destructive" role="alert">{getErrorMessage(error, m.agent_settings_save_failed())}</p>
  }
  if (pending) {
    return (
      <p className="m-0 flex shrink-0 items-center gap-1.5 text-xs text-foreground-secondary" role="status">
        <Loader2 aria-hidden className="size-3.5 animate-spin" />
        {m.agent_settings_auto_saving()}
      </p>
    )
  }
  return saved ? (
    <p className="m-0 flex shrink-0 items-center gap-1.5 text-xs text-foreground-secondary" role="status">
      <Check aria-hidden className="size-3.5" />
      {m.generation_layer_saved()}
    </p>
  ) : null
}
