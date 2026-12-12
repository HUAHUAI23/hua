import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type {
  AgentChainContextOverride,
  AgentContextSettings,
  UpsertAgentContextSettingsRequest,
} from '@mina/contracts/modules/agent/context-settings'
import { ChevronRight, Loader2 } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Switch } from '@mina/ui/components/switch'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { SettingsRow, SettingsSection } from '../../../components/settings/settings-rows'
import type { WebMessages } from '../../../lib/i18n-messages'
import { getErrorMessage } from '../../../lib/http'
import {
  getAgentChains,
  getAgentContextSettings,
  putAgentContextSettings,
} from '../api/agent-settings.client'

const contextSettingsKeys = {
  all: ['agent-settings'] as const,
  chains: () => [...contextSettingsKeys.all, 'chains'] as const,
  settings: () => [...contextSettingsKeys.all, 'context-settings'] as const,
}

const AUTO_SAVE_DELAY_MS = 700

const messageByKey = (m: WebMessages, key: string): string => {
  const candidate = (m as unknown as Record<string, unknown>)[key]
  return typeof candidate === 'function' ? (candidate as () => string)() : key
}

const chainOverrideByKey = (
  overrides: AgentChainContextOverride[],
  chainKey: ChainKey,
): AgentChainContextOverride | undefined =>
  overrides.find((override) => override.chainKey === chainKey)

const upsertChainOverride = (
  overrides: AgentChainContextOverride[],
  next: AgentChainContextOverride,
): AgentChainContextOverride[] => {
  const filtered = overrides.filter((override) => override.chainKey !== next.chainKey)
  return [...filtered, next].sort((left, right) => left.chainKey.localeCompare(right.chainKey))
}

interface ChainOverridePatch {
  historyMessageLimit?: number | null
  historyEnabled?: boolean
}

const patchChainOverride = (
  current: AgentChainContextOverride,
  patch: ChainOverridePatch,
): AgentChainContextOverride => ({
  chainKey: current.chainKey,
  historyMode: patch.historyEnabled === undefined
    ? current.historyMode
    : patch.historyEnabled
      ? 'enabled'
      : 'disabled',
  ...(typeof patch.historyMessageLimit === 'number'
    ? { historyMessageLimit: patch.historyMessageLimit }
    : patch.historyMessageLimit === null
      ? {}
      : current.historyMessageLimit !== undefined
        ? { historyMessageLimit: current.historyMessageLimit }
        : {}),
})

const toContextSettingsRequest = (settings: AgentContextSettings): UpsertAgentContextSettingsRequest => ({
  chainOverrides: settings.chainOverrides,
  defaults: { ...settings.defaults, historyEnabled: true },
})

const serializeContextSettingsRequest = (request: UpsertAgentContextSettingsRequest): string =>
  JSON.stringify(request)

export function ContextSettingsSection() {
  const m = useMessages()
  const queryClient = useQueryClient()
  const settingsQuery = useQuery({
    queryFn: async () => (await getAgentContextSettings()).item,
    queryKey: contextSettingsKeys.settings(),
  })
  const chainsQuery = useQuery({
    queryFn: async () => (await getAgentChains()).items,
    queryKey: contextSettingsKeys.chains(),
    staleTime: 10 * 60_000,
  })
  const [draft, setDraft] = useState<AgentContextSettings | undefined>(undefined)
  const lastSavedPayloadRef = useRef<string | undefined>(undefined)
  const latestSaveRef = useRef<{
    payload: UpsertAgentContextSettingsRequest
    serialized: string
  } | undefined>(undefined)
  const saveInFlightRef = useRef(false)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    if (settingsQuery.data) {
      lastSavedPayloadRef.current = serializeContextSettingsRequest(toContextSettingsRequest(settingsQuery.data))
      setDraft((current) => current ?? settingsQuery.data)
    }
  }, [settingsQuery.data])

  const saveMutation = useMutation({
    mutationFn: putAgentContextSettings,
    retry: 2,
  })
  const {
    error: saveError,
    isError: saveIsError,
    isPending: saveIsPending,
    mutate: saveContextSettings,
  } = saveMutation

  const flushSave = useCallback(() => {
    const pendingSave = latestSaveRef.current
    if (!pendingSave || pendingSave.serialized === lastSavedPayloadRef.current || saveInFlightRef.current) {
      return
    }
    const attemptedSerialized = pendingSave.serialized
    saveInFlightRef.current = true
    saveContextSettings(pendingSave.payload, {
      onSettled: (_response, error) => {
        saveInFlightRef.current = false
        const latestSave = latestSaveRef.current
        if (
          error &&
          (!latestSave ||
            latestSave.serialized === attemptedSerialized ||
            latestSave.serialized === lastSavedPayloadRef.current)
        ) {
          return
        }
        if (latestSave && latestSave.serialized !== lastSavedPayloadRef.current) {
          if (saveTimerRef.current) {
            clearTimeout(saveTimerRef.current)
          }
          saveTimerRef.current = setTimeout(flushSave, 0)
        }
      },
      onSuccess: (response) => {
        const savedPayload = toContextSettingsRequest(response.item)
        lastSavedPayloadRef.current = serializeContextSettingsRequest(savedPayload)
        queryClient.setQueryData(contextSettingsKeys.settings(), response.item)
      },
    })
  }, [queryClient, saveContextSettings])

  useEffect(() => {
    if (!draft) {
      return
    }
    const payload = toContextSettingsRequest(draft)
    const serialized = serializeContextSettingsRequest(payload)
    latestSaveRef.current = { payload, serialized }
    if (lastSavedPayloadRef.current === undefined) {
      lastSavedPayloadRef.current = serialized
      return
    }
    if (serialized === lastSavedPayloadRef.current) {
      return
    }
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
    }
    saveTimerRef.current = setTimeout(flushSave, AUTO_SAVE_DELAY_MS)
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
      }
    }
  }, [draft, flushSave])

  useEffect(() => () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
    }
  }, [])

  if (!draft) {
    return (
      <p className="flex items-center gap-2 text-sm text-foreground-secondary" role="status">
        <Loader2 aria-hidden className="size-4 animate-spin" />
        {m.agent_settings_loading()}
      </p>
    )
  }

  const chains = chainsQuery.data ?? []
  const updateOverride = (chainKey: ChainKey, patch: ChainOverridePatch) => {
    const chainDefaultHistoryEnabled =
      chains.find((chain) => chain.key === chainKey)?.defaultHistoryEnabled ?? draft.defaults.historyEnabled
    const current = chainOverrideByKey(draft.chainOverrides, chainKey) ?? {
      chainKey,
      historyMode: chainDefaultHistoryEnabled ? 'enabled' as const : 'disabled' as const,
      historyMessageLimit: draft.defaults.historyMessageLimit,
    }
    setDraft({
      ...draft,
      chainOverrides: upsertChainOverride(draft.chainOverrides, patchChainOverride(current, patch)),
    })
  }

  const saveState = saveIsPending
    ? <span className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status"><Loader2 aria-hidden className="size-3.5 animate-spin" />{m.agent_settings_auto_saving()}</span>
    : saveIsError ? <span className="text-xs text-destructive">{getErrorMessage(saveError, m.agent_settings_save_failed())}</span> : null
  const compression = draft.defaults.compression
  const setCompression = (patch: Partial<typeof compression>) =>
    setDraft({ ...draft, defaults: { ...draft.defaults, compression: { ...compression, ...patch } } })

  return (
    <div className="grid min-w-0 gap-8">
      <SettingsSection title={m.agent_settings_context_title()} description={m.agent_settings_context_hint()} action={saveState}>
        <SettingsRow label={m.agent_settings_context_asset_limit()} description={m.agent_settings_context_assets_section_hint()}>
          <NumberStepper ariaLabel={m.agent_settings_context_asset_limit()} className="w-36" min={1} max={50}
            value={draft.defaults.assetContextLimit}
            onChange={(assetContextLimit) => { if (assetContextLimit !== undefined) setDraft({ ...draft, defaults: { ...draft.defaults, assetContextLimit } }) }} />
        </SettingsRow>
        <SettingsRow label={m.agent_settings_context_video_frame_interval()} description={m.agent_settings_context_visual_section_hint()}>
          <NumberStepper ariaLabel={m.agent_settings_context_video_frame_interval()} className="w-36" min={1} max={10} suffix={m.agent_settings_unit_seconds()}
            value={draft.defaults.visualContext.videoFrameIntervalSeconds}
            onChange={(videoFrameIntervalSeconds) => {
              if (videoFrameIntervalSeconds !== undefined) setDraft({ ...draft, defaults: { ...draft.defaults, visualContext: { ...draft.defaults.visualContext, videoFrameIntervalSeconds } } })
            }} />
        </SettingsRow>
        <SettingsRow label={m.agent_settings_context_compression_enabled()} description={m.agent_settings_context_compression_section_hint()}>
          <Switch aria-label={m.agent_settings_context_compression_enabled()} checked={compression.enabled} onCheckedChange={(checked) => setCompression({ enabled: checked === true })} />
        </SettingsRow>
        {compression.enabled ? <>
          <SettingsRow label={m.agent_settings_context_compression_threshold_messages()} description={m.agent_settings_context_compression_enabled_hint()}>
            <NumberStepper ariaLabel={m.agent_settings_context_compression_threshold_messages()} className="w-36" min={1} max={500} largeStep={10}
              suffix={m.agent_settings_unit_messages()} value={compression.thresholdMessages}
              onChange={(thresholdMessages) => { if (thresholdMessages !== undefined) setCompression({ thresholdMessages }) }} />
          </SettingsRow>
          <SettingsRow label={m.agent_settings_context_compression_threshold_characters()}>
            <NumberStepper ariaLabel={m.agent_settings_context_compression_threshold_characters()} className="w-36" min={1_000} max={500_000} step={1_000} largeStep={10_000}
              suffix={m.agent_settings_unit_characters()} value={compression.thresholdCharacters}
              onChange={(thresholdCharacters) => { if (thresholdCharacters !== undefined) setCompression({ thresholdCharacters }) }} />
          </SettingsRow>
          {/* The prompt is for the few who want to change how history is summarised: folded until asked for. */}
          <Collapsible>
            <CollapsibleTrigger className="group flex w-full items-center gap-2 px-4 py-3 text-left text-sm text-foreground transition-colors hover:bg-accent">
              <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
              {m.agent_settings_context_compression_prompt()}
            </CollapsibleTrigger>
            <CollapsibleContent className="px-4 pb-4">
              <Textarea aria-label={m.agent_settings_context_compression_prompt()} className="min-h-48 text-sm leading-6"
                onChange={(event) => setCompression({ prompt: event.target.value })} value={compression.prompt} />
            </CollapsibleContent>
          </Collapsible>
        </> : null}
      </SettingsSection>

      <SettingsSection title={m.agent_settings_context_chain_history_section()} description={m.agent_settings_context_chain_history_section_hint()}>
        {chains.map((chain) => {
          const override = chainOverrideByKey(draft.chainOverrides, chain.key)
          const historyEnabled = (override?.historyMode ?? (chain.defaultHistoryEnabled ? 'enabled' : 'disabled')) === 'enabled'
          const historyMessageLimit = override?.historyMessageLimit ?? draft.defaults.historyMessageLimit
          const title = messageByKey(m, chain.titleMessageKey)
          return (
            <SettingsRow key={chain.key} label={title}>
              <div className="flex items-center gap-3">
                <NumberStepper ariaLabel={m.agent_settings_context_chain_limit_of({ chain: title })} className={cn('w-36', !historyEnabled && 'opacity-50')} min={1} max={200}
                  suffix={m.agent_settings_unit_messages()} value={historyMessageLimit}
                  onChange={(limit) => { if (limit !== undefined) updateOverride(chain.key, { historyMessageLimit: limit }) }} />
                <Switch aria-label={m.agent_settings_context_chain_history_of({ chain: title })} checked={historyEnabled}
                  onCheckedChange={(checked) => updateOverride(chain.key, { historyEnabled: checked === true })} />
              </div>
            </SettingsRow>
          )
        })}
      </SettingsSection>
    </div>
  )
}
