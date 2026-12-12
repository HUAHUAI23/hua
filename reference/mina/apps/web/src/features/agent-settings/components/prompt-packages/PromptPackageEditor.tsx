import { useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { AgentPromptPackage, PromptPackageModuleListResponse } from '@mina/contracts/modules/agent/prompt-package'
import { ArrowLeft, Check, Loader2, Lock, Plus, Trash2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Switch } from '@mina/ui/components/switch'
import { Tabs, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import type { WebMessages } from '../../../../lib/i18n-messages'
import {
  promptModulesPayload,
  renderPromptPreviewText,
  toEditable,
  type EditableModule,
  type PromptModulesAutoSavePayload,
} from '../../domain/prompt-preview'
import { useDebouncedAutoSave } from '../../hooks/use-debounced-auto-save'
import {
  promptPackageKeys,
  savePromptPackageModules,
  usePromptPackageChains,
  usePromptPackageModules,
  usePromptPackagePreview,
} from '../../hooks/use-prompt-packages'

const serializePayload = (payload: unknown) => JSON.stringify(payload)

const messageByKey = (m: WebMessages, key: string): string => {
  const value = (m as unknown as Record<string, (() => string) | undefined>)[key]
  return value ? value() : key
}

const FAMILY_ORDER = ['conversation', 'writing', 'assets', 'style', 'production'] as const

const familyLabel = (m: WebMessages, family: string): string =>
  family === 'conversation' ? m.prompt_editor_family_conversation()
    : family === 'writing' ? m.prompt_editor_family_writing()
      : family === 'assets' ? m.prompt_editor_family_assets()
        : family === 'style' ? m.prompt_editor_family_style()
          : family === 'production' ? m.prompt_editor_family_production()
            : family

interface PromptModuleListProps {
  modules: EditableModule[]
  readOnly?: boolean | undefined
  onChange(modules: EditableModule[]): void
}

/**
 * Each module is one card: a numbered title you edit in place, its switch,
 * and the prompt body as the card itself rather than a box inside a box.
 * A system package shows the same cards as plain text — readable, with no
 * control that pretends it could be changed.
 */
function PromptModuleList({ modules, onChange, readOnly }: PromptModuleListProps) {
  const { messages: m } = useI18n()
  const patch = (index: number, next: Partial<EditableModule>) =>
    onChange(modules.map((item, itemIndex) => itemIndex === index ? { ...item, ...next } : item))

  return (
    <div className="grid gap-3">
      {modules.length === 0 ? (
        <p className="m-0 rounded-lg bg-muted px-4 py-6 text-center text-xs leading-5 text-muted-foreground">
          {readOnly ? m.prompt_editor_no_modules_read_only() : m.prompt_editor_no_modules()}
        </p>
      ) : null}
      {modules.map((module, index) => (
        <article
          className={cn(
            'group overflow-hidden rounded-lg border border-border bg-background transition-colors focus-within:border-input',
            !module.isEnabled && 'bg-muted/40',
          )}
          data-testid="prompt-module"
          key={module.id ?? `new-${index}`}
        >
          <header className="flex min-h-10 items-center gap-2 border-b border-border-subtle py-1.5 pl-3 pr-2">
            <span className="w-5 shrink-0 text-xs tabular-nums text-foreground-quaternary">{String(index + 1).padStart(2, '0')}</span>
            {readOnly ? (
              <h4 className="m-0 min-w-0 flex-1 truncate text-sm font-medium text-foreground">{module.name}</h4>
            ) : (
              <Input
                aria-label={m.agent_settings_module_name()}
                className="h-7 min-w-0 flex-1 border-transparent bg-transparent px-1.5 text-sm font-medium text-foreground shadow-none hover:bg-accent focus-visible:bg-background"
                onChange={(event) => patch(index, { name: event.target.value })}
                value={module.name}
              />
            )}
            {!module.isEnabled ? (
              <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground">{m.prompt_editor_module_off()}</span>
            ) : null}
            {readOnly ? null : (
              <span className="flex shrink-0 items-center gap-1">
                <Switch
                  aria-label={m.prompt_editor_module_enabled()}
                  checked={module.isEnabled}
                  onCheckedChange={(checked) => patch(index, { isEnabled: checked === true })}
                />
                <Button
                  aria-label={m.agent_settings_module_delete()}
                  className="text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:text-destructive"
                  onClick={() => onChange(modules.filter((_item, itemIndex) => itemIndex !== index))}
                  size="icon-sm"
                  type="button"
                  variant="ghost"
                >
                  <Trash2 aria-hidden />
                </Button>
              </span>
            )}
          </header>
          {readOnly ? (
            <div className={cn('whitespace-pre-wrap px-4 py-3 text-caption leading-6', module.isEnabled ? 'text-foreground-secondary' : 'text-muted-foreground')}>
              {module.content}
            </div>
          ) : (
            <Textarea
              aria-label={m.prompt_editor_module_content({ name: module.name || m.agent_settings_module_new_name() })}
              className={cn(
                'min-h-28 resize-none rounded-none border-0 bg-transparent px-4 py-3 text-caption leading-6 shadow-none hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0',
                module.isEnabled ? 'text-foreground' : 'text-muted-foreground',
              )}
              onChange={(event) => patch(index, { content: event.target.value })}
              placeholder={m.prompt_editor_module_placeholder()}
              value={module.content}
            />
          )}
        </article>
      ))}
      {readOnly ? null : (
        <Button
          className="w-fit gap-1.5 text-muted-foreground hover:text-foreground"
          onClick={() => onChange([...modules, { content: '', isEnabled: true, name: m.agent_settings_module_new_name() }])}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Plus aria-hidden />
          {m.agent_settings_module_add()}
        </Button>
      )}
    </div>
  )
}

export function PromptPackageEditor({
  activePackage,
  onBack,
}: {
  activePackage: AgentPromptPackage
  onBack(): void
}) {
  const { locale, messages: m } = useI18n()
  const queryClient = useQueryClient()
  const chainsQuery = usePromptPackageChains()
  const chains = chainsQuery.data ?? []
  const [chainKey, setChainKey] = useState<ChainKey | undefined>(undefined)
  const activeChainKey = chainKey ?? (chains[0]?.key as ChainKey | undefined)
  const modulesQuery = usePromptPackageModules(activePackage.id, activeChainKey, locale)
  const previewQuery = usePromptPackagePreview(activePackage.id, activeChainKey, locale)
  const [draftModules, setDraftModules] = useState<EditableModule[] | undefined>(undefined)
  const [view, setView] = useState<'modules' | 'preview'>('modules')
  const draftLoadKeyRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    const loadKey = activeChainKey ? `${activePackage.id}:${activeChainKey}:${locale}` : undefined
    if (!loadKey) {
      draftLoadKeyRef.current = undefined
      setDraftModules(undefined)
      return
    }
    if (!modulesQuery.data || draftLoadKeyRef.current === loadKey) {
      return
    }
    draftLoadKeyRef.current = loadKey
    setDraftModules(toEditable(modulesQuery.data))
  }, [activeChainKey, activePackage.id, locale, modulesQuery.data])

  const modules = draftModules ?? []
  const previewText = useMemo(
    () => renderPromptPreviewText(previewQuery.data, modules, m),
    [m, modules, previewQuery.data],
  )
  const draftPayload: PromptModulesAutoSavePayload | undefined = activeChainKey && draftModules
    ? {
        chainKey: activeChainKey,
        locale,
        packageId: activePackage.id,
        ...promptModulesPayload(draftModules),
      }
    : undefined
  const baselinePayload: PromptModulesAutoSavePayload | undefined = activeChainKey && modulesQuery.data
    ? {
        chainKey: activeChainKey,
        locale,
        packageId: activePackage.id,
        ...promptModulesPayload(toEditable(modulesQuery.data)),
      }
    : undefined
  const autoSave = useDebouncedAutoSave<PromptModulesAutoSavePayload, PromptPackageModuleListResponse>(draftPayload, {
    ...(baselinePayload ? { baselinePayload } : {}),
    enabled: Boolean(!activePackage.isSystem && activeChainKey && draftModules),
    getLastSavedPayload: (response, payload) => ({
      chainKey: payload.chainKey,
      locale: payload.locale,
      packageId: payload.packageId,
      ...promptModulesPayload(toEditable(response.items)),
    }),
    onSuccess: (response, payload) => {
      queryClient.setQueryData(promptPackageKeys.modules(payload.packageId, payload.chainKey, payload.locale), response.items)
      void queryClient.invalidateQueries({ queryKey: promptPackageKeys.preview(payload.packageId, payload.chainKey, payload.locale) })
      void queryClient.invalidateQueries({ queryKey: promptPackageKeys.list() })
      setDraftModules((current) => {
        if (!current || payload.packageId !== activePackage.id || payload.chainKey !== activeChainKey || payload.locale !== locale) {
          return current
        }
        const saved = toEditable(response.items)
        return current.map((module, index) => {
          if (module.id) {
            return module
          }
          const savedModule = saved[index]
          return savedModule?.id ? { ...module, id: savedModule.id } : module
        })
      })
    },
    resetKey: activeChainKey ? `${activePackage.id}:${activeChainKey}:${locale}` : activePackage.id,
    save: savePromptPackageModules,
    serialize: serializePayload,
  })

  const activeChain = chains.find((chain) => chain.key === activeChainKey)
  const families = FAMILY_ORDER
    .map((family) => ({ family, items: chains.filter((chain) => chain.family === family) }))
    .filter((group) => group.items.length > 0)
  const readOnly = Boolean(activePackage.isSystem)

  return (
    <section className="grid max-w-6xl gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex min-w-0 items-center gap-2">
          <Button aria-label={m.agent_settings_prompt_package_back()} className="text-muted-foreground hover:text-foreground" onClick={onBack} size="icon-sm" type="button" variant="ghost">
            <ArrowLeft aria-hidden />
          </Button>
          <h2 className="m-0 min-w-0 truncate text-base leading-tight font-semibold text-foreground">{activePackage.name}</h2>
          {activePackage.isActive ? (
            <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs font-medium text-foreground ring-1 ring-border">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
              {m.agent_settings_prompt_package_active()}
            </span>
          ) : null}
          {readOnly ? (
            <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-muted px-2 text-xs text-muted-foreground">
              <Lock aria-hidden className="size-3" />
              {m.prompt_package_system_read_only()}
            </span>
          ) : null}
        </div>
        {autoSave.isError ? (
          <p className="m-0 text-xs text-destructive" role="alert">{getErrorMessage(autoSave.error, m.agent_settings_save_failed())}</p>
        ) : autoSave.isPending ? (
          <p className="m-0 flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Loader2 aria-hidden className="size-3.5 animate-spin" />
            {m.agent_settings_auto_saving()}
          </p>
        ) : !readOnly && draftModules ? (
          <p className="m-0 flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Check aria-hidden className="size-3.5" />
            {m.prompt_editor_saved_automatically()}
          </p>
        ) : null}
      </header>
      {readOnly ? <p className="m-0 rounded-md bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground">{m.prompt_editor_read_only_hint()}</p> : null}
      <div className="grid items-start gap-6 md:grid-cols-[12.5rem_minmax(0,1fr)]">
        {/* Chains grouped by what they do; a long flat tab strip wrapped into an unreadable block. */}
        <nav aria-label={m.prompt_editor_chains()} className="grid gap-4 md:sticky md:top-0">
          {families.map((group) => (
            <div className="grid gap-0.5" key={group.family}>
              <span className="px-2 pb-1 text-xs font-medium text-foreground-quaternary">{familyLabel(m, group.family)}</span>
              {group.items.map((chain) => (
                <button
                  aria-current={chain.key === activeChainKey ? 'page' : undefined}
                  className={cn(
                    'flex min-h-8 items-center rounded-md px-2 text-left text-sm transition-colors',
                    chain.key === activeChainKey ? 'bg-accent font-medium text-foreground' : 'text-foreground-secondary hover:bg-accent hover:text-foreground',
                  )}
                  key={chain.key}
                  onClick={() => { setChainKey(chain.key as ChainKey); setView('modules') }}
                  type="button"
                >
                  <span className="truncate">{messageByKey(m, chain.titleMessageKey)}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="grid min-w-0 content-start gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="grid min-w-0 gap-1">
              <h3 className="m-0 text-sm font-semibold text-foreground">{activeChain ? messageByKey(m, activeChain.titleMessageKey) : ''}</h3>
              {activeChain ? <p className="m-0 text-xs leading-5 text-muted-foreground">{messageByKey(m, activeChain.descriptionMessageKey)}</p> : null}
            </div>
            <Tabs onValueChange={(value) => setView(value as 'modules' | 'preview')} value={view}>
              <TabsList>
                <TabsTrigger value="modules">{m.prompt_editor_view_modules({ count: modules.length })}</TabsTrigger>
                <TabsTrigger value="preview">{m.agent_settings_preview_title()}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          {view === 'modules' ? (
            modulesQuery.isLoading || !draftModules ? (
              <p className="m-0 flex items-center gap-2 text-xs text-muted-foreground" role="status">
                <Loader2 aria-hidden className="size-3.5 animate-spin" />
                {m.agent_settings_loading()}
              </p>
            ) : (
              <PromptModuleList modules={modules} onChange={setDraftModules} readOnly={readOnly} />
            )
          ) : (
            <pre className="m-0 whitespace-pre-wrap rounded-lg bg-muted px-4 py-3 font-mono text-xs leading-6 text-foreground-secondary">
              {previewText ?? m.agent_settings_loading()}
            </pre>
          )}
        </div>
      </div>
    </section>
  )
}
