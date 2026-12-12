import { ModelChoicePicker } from '../../../components/settings/model-choice-picker'
import { LanguageModelDefaultsSection } from './LanguageModelDefaultsSection'
import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  GenerationProfile,
  GenerationProfileResponse,
  UpsertGenerationProfileRequest,
} from '@mina/contracts/modules/agent/generation-profile'
import { Loader2 } from 'lucide-react'
import { useMessages } from '../../../app/i18n-provider'
import { AccountPageShell } from '../../account/components/account-page-shell'
import { getErrorMessage } from '../../../lib/http'
import { filterAvailableModelDescriptors } from '../../workflow-canvas/forms/model-availability'
import {
  getGenerationProfile,
  putGenerationProfile,
} from '../api/agent-settings.client'
import { generationProfileKeys } from '../api/generation-profile-keys'
import { useTaskModelCatalog } from '../../workflow-canvas/forms/api/use-available-model-keys'
import {
  createImageDefaultsForModel,
  createVideoDefaultsForModel,
  currentProfileModelDescriptor,
  descriptorByValue,
  modelValue,
  supportsVideoAudio,
} from '../domain/generation-profile-defaults'
import { useDebouncedAutoSave } from '../hooks/use-debounced-auto-save'
import { ContextSettingsSection } from './ContextSettingsSection'
import { ImageDefaultsFields, VideoDurationField, VideoFrameFields } from './GenerationDefaultsFields'
import { SettingsRow, SettingsSection } from '../../../components/settings/settings-rows'
import { mediaModelPickerChoices } from '../domain/media-model-choices'
import { Switch } from '@mina/ui/components/switch'
import { Button } from '@mina/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { PromptPackagesSection } from './PromptPackagesSection'


const serializePayload = <TPayload,>(payload: TPayload): string => JSON.stringify(payload)

export type AgentSettingsTab = 'models' | 'packages'

/**
 * Account-wide assistant configuration. It reaches every chain the
 * account runs — the studio's stages as much as a canvas chat — so it
 * sits with the account pages and wears their frame. Models and prompt
 * packages are two tabs, so a package opens on the whole page instead of
 * at the bottom of the model settings.
 */
export function AgentSettingsPage({ create = false, onCreateOpened, onTabChange, tab = 'models' }: {
  create?: boolean
  onCreateOpened?(): void
  onTabChange?(tab: AgentSettingsTab): void
  tab?: AgentSettingsTab
}) {
  const m = useMessages()
  return (
    <AccountPageShell contentClassName={tab === 'packages' ? 'max-w-6xl content-start gap-6' : 'max-w-4xl content-start gap-6'} title={m.agent_settings_title()}>
      {/* The navigation names the page; it opens straight on the settings. */}
      <h1 className="sr-only">{m.agent_settings_title()}</h1>
      <Tabs value={tab} onValueChange={value => onTabChange?.(value as AgentSettingsTab)} className="min-w-0 gap-6">
        <div className="border-b border-border">
          <TabsList variant="line" className="gap-1 p-0">
            <TabsTrigger value="models" className="h-9 px-3 text-sm font-medium">{m.agent_settings_tab_models()}</TabsTrigger>
            <TabsTrigger value="packages" className="h-9 px-3 text-sm font-medium">{m.agent_settings_tab_packages()}</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="models" className="grid min-w-0 content-start gap-9">
          <LanguageModelDefaultsSection />
          <GenerationProfileSection />
          <ContextSettingsSection />
        </TabsContent>
        <TabsContent value="packages" className="min-w-0">
          <PromptPackagesSection autoCreate={create} onAutoCreateOpened={onCreateOpened} />
        </TabsContent>
      </Tabs>
    </AccountPageShell>
  )
}

export function GenerationProfileSection() {
  const m = useMessages()
  const queryClient = useQueryClient()
  const profileQuery = useQuery({
    queryFn: async () => (await getGenerationProfile()).item,
    queryKey: generationProfileKeys.account(),
  })
  const catalogItems = useTaskModelCatalog().data?.items
  const [draft, setDraft] = useState<GenerationProfile | undefined>(undefined)
  useEffect(() => {
    if (profileQuery.data && !draft) {
      setDraft(profileQuery.data)
    }
  }, [draft, profileQuery.data])

  const imageModels = useMemo(() => {
    if (catalogItems) {
      return filterAvailableModelDescriptors(catalogItems.filter((model) => model.kind === 'image_generation'))
    }
    if (!draft) {
      return []
    }
    return [currentProfileModelDescriptor({
      defaults: draft.imageDefaults.params,
      kind: 'image_generation',
      model: draft.imageDefaults.model,
      provider: draft.imageDefaults.providerName,
    })]
  }, [catalogItems, draft])
  const videoModels = useMemo(() => {
    if (catalogItems) {
      return filterAvailableModelDescriptors(catalogItems.filter((model) => model.kind === 'video_generation'))
    }
    if (!draft) {
      return []
    }
    return [currentProfileModelDescriptor({
      defaults: draft.videoDefaults.params,
      kind: 'video_generation',
      model: draft.videoDefaults.model,
      provider: draft.videoDefaults.providerName,
    })]
  }, [catalogItems, draft])
  const draftPayload = draft
    ? {
        imageDefaults: draft.imageDefaults,
        videoDefaults: draft.videoDefaults,
      } satisfies UpsertGenerationProfileRequest
    : undefined
  const baselinePayload = profileQuery.data
    ? {
        imageDefaults: profileQuery.data.imageDefaults,
        videoDefaults: profileQuery.data.videoDefaults,
      } satisfies UpsertGenerationProfileRequest
    : undefined
  const autoSave = useDebouncedAutoSave<Pick<GenerationProfile, 'imageDefaults' | 'videoDefaults'>, GenerationProfileResponse>(draftPayload, {
    ...(baselinePayload ? { baselinePayload } : {}),
    getLastSavedPayload: (response) => ({
      imageDefaults: response.item.imageDefaults,
      videoDefaults: response.item.videoDefaults,
    }),
    onSuccess: (response, attemptedPayload) => {
      queryClient.setQueryData(generationProfileKeys.account(), response.item)
      // Every project and canvas that inherits a kind resolves through this.
      void queryClient.invalidateQueries({ queryKey: generationProfileKeys.all, predicate: (query) => query.queryKey[1] !== 'account' })
      setDraft((current) => {
        if (!current) {
          return current
        }
        const currentPayload = {
          imageDefaults: current.imageDefaults,
          videoDefaults: current.videoDefaults,
        } satisfies UpsertGenerationProfileRequest
        if (serializePayload(currentPayload) !== serializePayload(attemptedPayload)) {
          return current
        }
        return {
          ...current,
          imageDefaults: response.item.imageDefaults,
          videoDefaults: response.item.videoDefaults,
        }
      })
    },
    resetKey: profileQuery.data?.id ?? 'generation-profile',
    save: payload => putGenerationProfile({
      ...(serializePayload(payload.imageDefaults) !== serializePayload(profileQuery.data?.imageDefaults) ? { imageDefaults: payload.imageDefaults } : {}),
      ...(serializePayload(payload.videoDefaults) !== serializePayload(profileQuery.data?.videoDefaults) ? { videoDefaults: payload.videoDefaults } : {}),
    }),
    serialize: serializePayload,
  })

  if (!draft && profileQuery.isError) return <div className="flex items-center justify-between gap-3 text-sm" role="alert"><span>{getErrorMessage(profileQuery.error, m.model_defaults_loading_failed())}</span><Button variant="ghost" size="sm" onClick={() => void profileQuery.refetch()}>{m.model_defaults_retry()}</Button></div>

  if (!draft) {
    return (
      <p className="flex items-center gap-2 text-sm text-foreground-secondary" role="status">
        <Loader2 aria-hidden className="size-4 animate-spin" />
        {m.agent_settings_loading()}
      </p>
    )
  }

  const selectedImageModel = descriptorByValue(imageModels, modelValue({
    model: draft.imageDefaults.model,
    provider: draft.imageDefaults.providerName,
  }))
  const selectedVideoModel = descriptorByValue(videoModels, modelValue({
    model: draft.videoDefaults.model,
    provider: draft.videoDefaults.providerName,
  }))
  const hasImageModels = imageModels.length > 0
  const hasVideoModels = videoModels.length > 0

  const saveState = autoSave.isPending
    ? <span className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status"><Loader2 aria-hidden className="size-3.5 animate-spin" />{m.agent_settings_auto_saving()}</span>
    : autoSave.isError ? <span className="text-xs text-destructive">{getErrorMessage(autoSave.error, m.agent_settings_save_failed())}</span> : null

  return (
    <SettingsSection title={m.agent_settings_profile_title()} description={m.agent_settings_profile_hint()} action={saveState}>
      <SettingsRow label={m.agent_settings_image_model()} description={m.agent_settings_image_defaults_hint()}>
        <div className="grid w-full min-w-0 gap-1.5">
        <ModelChoicePicker
          clearable={false}
          label={m.agent_settings_image_model()}
          disabled={!hasImageModels}
          onChange={values => {
            const value = values[0] ?? ''
            const nextModel = descriptorByValue(imageModels, value)
            if (nextModel) setDraft({ ...draft, imageDefaults: createImageDefaultsForModel(nextModel, draft.imageDefaults) })
          }}
          value={[modelValue({ provider: draft.imageDefaults.providerName, model: draft.imageDefaults.model })]}
          emptyLabel={m.agent_settings_no_image_models_available()}
          options={mediaModelPickerChoices(imageModels, m)}
        />
        {catalogItems && !selectedImageModel ? <p className="m-0 text-xs leading-5 wrap-anywhere text-warning">{m.model_defaults_media_unavailable({ model: draft.imageDefaults.model })}</p> : null}
        </div>
      </SettingsRow>
      <SettingsRow label={m.agent_settings_image_frame()}>
        <div className="grid w-full gap-2 sm:grid-flow-col">
          <ImageDefaultsFields bare model={selectedImageModel} onChange={(imageDefaults) => setDraft({ ...draft, imageDefaults })} value={draft.imageDefaults} />
        </div>
      </SettingsRow>
      <SettingsRow label={m.agent_settings_video_model()} description={m.agent_settings_video_defaults_hint()}>
        <div className="grid w-full min-w-0 gap-1.5">
        <ModelChoicePicker
          clearable={false}
          label={m.agent_settings_video_model()}
          disabled={!hasVideoModels}
          onChange={values => {
            const value = values[0] ?? ''
            const nextModel = descriptorByValue(videoModels, value)
            if (nextModel) setDraft({ ...draft, videoDefaults: createVideoDefaultsForModel(nextModel, draft.videoDefaults) })
          }}
          value={[modelValue({ provider: draft.videoDefaults.providerName, model: draft.videoDefaults.model })]}
          emptyLabel={m.agent_settings_no_video_models_available()}
          options={mediaModelPickerChoices(videoModels, m)}
        />
        {catalogItems && !selectedVideoModel ? <p className="m-0 text-xs leading-5 wrap-anywhere text-warning">{m.model_defaults_media_unavailable({ model: draft.videoDefaults.model })}</p> : null}
        </div>
      </SettingsRow>
      <SettingsRow label={m.agent_settings_video_frame()}>
        <div className="grid w-full gap-2 sm:grid-flow-col">
          <VideoFrameFields bare model={selectedVideoModel} onChange={(videoDefaults) => setDraft({ ...draft, videoDefaults })} value={draft.videoDefaults} />
        </div>
      </SettingsRow>
      <SettingsRow label={m.agent_settings_default_duration()} description={m.agent_settings_duration_hint()}>
        <VideoDurationField compact model={selectedVideoModel} onChange={(videoDefaults) => setDraft({ ...draft, videoDefaults })} value={draft.videoDefaults} />
      </SettingsRow>
      {supportsVideoAudio(selectedVideoModel) ? <SettingsRow inlineControl label={m.agent_settings_generate_audio()} description={m.agent_settings_generate_audio_hint()}>
        <Switch
          aria-label={m.agent_settings_generate_audio()}
          checked={draft.videoDefaults.generateAudio ?? true}
          onCheckedChange={(checked) => setDraft({ ...draft, videoDefaults: { ...draft.videoDefaults, generateAudio: checked === true } })}
        />
      </SettingsRow> : null}
      <SettingsRow inlineControl label={m.agent_settings_character_fallback()} description={m.agent_settings_character_fallback_hint()}>
        <Switch
          aria-label={m.agent_settings_character_fallback()}
          checked={draft.videoDefaults.characterImageFallback}
          onCheckedChange={(checked) => setDraft({ ...draft, videoDefaults: { ...draft.videoDefaults, characterImageFallback: checked === true } })}
        />
      </SettingsRow>
    </SettingsSection>
  )
}
