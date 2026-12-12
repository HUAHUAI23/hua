import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { AccountGenerationDefaultsConfig, AccountGenerationDefaultsView } from '@mina/contracts/modules/admin'
import type { ImageGenerationDefaults, VideoGenerationDefaults } from '@mina/contracts/modules/agent/generation-profile'
import { Button } from '@mina/ui/components/button'
import { Switch } from '@mina/ui/components/switch'
import { useMessages } from '../../../../app/i18n-provider'
import { ModelChoicePicker } from '../../../../components/settings/model-choice-picker'
import { SettingsRow, SettingsSection } from '../../../../components/settings/settings-rows'
import { ApiClientError, getErrorMessage } from '../../../../lib/http'
import { generationProfileKeys } from '../../../agent-settings/api/generation-profile-keys'
import { ImageDefaultsFields, VideoDurationField, VideoFrameFields } from '../../../agent-settings/components/GenerationDefaultsFields'
import { createImageDefaultsForModel, createVideoDefaultsForModel, descriptorByValue, modelValue } from '../../../agent-settings/domain/generation-profile-defaults'
import { mediaModelPickerChoices } from '../../../agent-settings/domain/media-model-choices'
import { getAccountGenerationDefaults, saveAccountGenerationDefaults } from '../../api/system-settings.client'

const queryKey = ['admin', 'account-generation-defaults'] as const
type Layer = 'platform' | 'account'

export function AccountGenerationDefaults() {
  const m = useMessages()
  const query = useQuery({ queryKey, queryFn: getAccountGenerationDefaults, refetchOnWindowFocus: false })
  if (query.isError) return <div className="grid gap-3" role="alert">
    <p className="m-0 text-sm text-destructive">{getErrorMessage(query.error)}</p>
    <Button className="w-fit" variant="outline" onClick={() => void query.refetch()}>{m.settings_retry()}</Button>
  </div>
  if (!query.data) return <p className="flex items-center gap-2 py-2 text-sm text-muted-foreground" role="status"><Loader2 aria-hidden className="size-4 animate-spin" />{m.agent_settings_loading()}</p>
  return <DefaultsForm key={query.data.revision} view={query.data} />
}

function DefaultsForm({ view }: { view: AccountGenerationDefaultsView }) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const [config, setConfig] = useState<AccountGenerationDefaultsConfig>(view.config)
  const mutation = useMutation({
    mutationFn: () => saveAccountGenerationDefaults({ expectedRevision: view.revision, config }),
    onSuccess: async result => {
      queryClient.setQueryData(queryKey, result)
      await queryClient.invalidateQueries({ queryKey: generationProfileKeys.all })
      toast.success(m.settings_saved())
    },
  })

  const platformImage = config.platformImageDefaults ?? view.defaults.imageDefaults
  const platformVideo = config.platformVideoDefaults ?? view.defaults.videoDefaults
  const accountImage = config.imageDefaults ?? platformImage
  const accountVideo = config.videoDefaults ?? platformVideo
  const imageModels = view.models.filter(model => model.kind === 'image_generation')
  const videoModels = view.models.filter(model => model.kind === 'video_generation')
  const setLayer = <K extends keyof AccountGenerationDefaultsConfig>(key: K, value: AccountGenerationDefaultsConfig[K]) => setConfig(current => ({ ...current, [key]: value }))

  const renderMediaRows = (layer: Layer) => {
    const imageKey = layer === 'platform' ? 'platformImageDefaults' : 'imageDefaults'
    const videoKey = layer === 'platform' ? 'platformVideoDefaults' : 'videoDefaults'
    const image = layer === 'platform' ? platformImage : accountImage
    const video = layer === 'platform' ? platformVideo : accountVideo
    const imageValue = config[imageKey]
    const videoValue = config[videoKey]
    const imageModel = descriptorByValue(imageModels, modelValue({ provider: image.providerName, model: image.model }))
    const videoModel = descriptorByValue(videoModels, modelValue({ provider: video.providerName, model: video.model }))
    const inheritedImage = layer === 'platform' ? view.defaults.imageDefaults : platformImage
    const inheritedVideo = layer === 'platform' ? view.defaults.videoDefaults : platformVideo
    const inheritedName = (kind: 'image' | 'video') => {
      const defaults = kind === 'image' ? inheritedImage : inheritedVideo
      return view.models.find(model => model.provider === defaults.providerName && model.model === defaults.model)?.displayName ?? defaults.model
    }
    const updateImage = (value: ImageGenerationDefaults) => setLayer(imageKey, value)
    const updateVideo = (value: VideoGenerationDefaults) => setLayer(videoKey, value)
    return <>
      <SettingsRow label={m.agent_settings_image_model()} description={layer === 'platform' ? m.admin_generation_platform_follow_hint() : m.admin_generation_account_follow_hint()}>
        <ModelChoicePicker allowCustom label={m.agent_settings_image_model()} triggerClassName="w-full"
          emptyLabel={layer === 'platform' ? m.admin_generation_platform_builtin({ model: inheritedName('image') }) : m.admin_generation_account_follow({ model: inheritedName('image') })}
          options={mediaModelPickerChoices(imageModels, m)} value={imageValue ? [modelValue({ provider: image.providerName, model: image.model })] : []}
          onChange={values => {
            const model = descriptorByValue(imageModels, values[0] ?? '')
            setLayer(imageKey, model ? createImageDefaultsForModel(model, image) : null)
          }} />
      </SettingsRow>
      {imageModel ? <SettingsRow label={m.agent_settings_image_frame()}>
        <div className="grid w-full gap-2 sm:grid-flow-col"><ImageDefaultsFields bare model={imageModel} value={image} onChange={updateImage} /></div>
      </SettingsRow> : null}
      <SettingsRow label={m.agent_settings_video_model()} description={layer === 'platform' ? m.admin_generation_platform_follow_hint() : m.admin_generation_account_follow_hint()}>
        <ModelChoicePicker allowCustom label={m.agent_settings_video_model()} triggerClassName="w-full"
          emptyLabel={layer === 'platform' ? m.admin_generation_platform_builtin({ model: inheritedName('video') }) : m.admin_generation_account_follow({ model: inheritedName('video') })}
          options={mediaModelPickerChoices(videoModels, m)} value={videoValue ? [modelValue({ provider: video.providerName, model: video.model })] : []}
          onChange={values => {
            const model = descriptorByValue(videoModels, values[0] ?? '')
            setLayer(videoKey, model ? createVideoDefaultsForModel(model, video) : null)
          }} />
      </SettingsRow>
      {videoModel ? <>
        <SettingsRow label={m.agent_settings_video_frame()}>
          <div className="grid w-full gap-2 sm:grid-flow-col"><VideoFrameFields bare model={videoModel} value={video} onChange={updateVideo} /></div>
        </SettingsRow>
        <SettingsRow label={m.agent_settings_default_duration()} description={m.agent_settings_duration_hint()}>
          <VideoDurationField compact model={videoModel} value={video} onChange={updateVideo} />
        </SettingsRow>
        <SettingsRow label={m.agent_settings_character_fallback()} description={m.agent_settings_character_fallback_hint()}>
          <Switch aria-label={m.agent_settings_character_fallback()} checked={video.characterImageFallback}
            onCheckedChange={characterImageFallback => updateVideo({ ...video, characterImageFallback })} />
        </SettingsRow>
      </> : null}
    </>
  }

  return <form className="grid gap-6" onSubmit={event => { event.preventDefault(); mutation.mutate() }}>
    <fieldset className="grid min-w-0 gap-6" disabled={mutation.isPending}>
      <SettingsSection title={m.admin_generation_platform_title()} description={m.admin_generation_platform_hint()}>
        {renderMediaRows('platform')}
      </SettingsSection>
      <SettingsSection title={m.admin_generation_account_title()} description={m.admin_generation_account_hint()}>
        {renderMediaRows('account')}
      </SettingsSection>
    </fieldset>
    {mutation.isError ? <p className="m-0 text-sm text-destructive" role="alert">{mutation.error instanceof ApiClientError && mutation.error.code === 'SYSTEM_SETTINGS_CONFLICT' ? m.system_revision_conflict() : getErrorMessage(mutation.error)}</p> : null}
    <div className="flex justify-end border-t border-border pt-4">
      <Button type="submit" disabled={mutation.isPending || JSON.stringify(config) === JSON.stringify(view.config)}>
        {mutation.isPending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}{m.settings_save()}
      </Button>
    </div>
  </form>
}
