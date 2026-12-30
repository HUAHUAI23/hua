/** 对话与画布共用 Host 推送的来源和账号摘要，切换只通过设置中的用户操作完成。 */
import { useEffect, useLayoutEffect, useSyncExternalStore, type ComponentType } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ComposerBlock } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ModelDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@hua/ui-account/client'
import type { CapabilitySource } from './connection-health-domain.ts'
import type { ConnectionTests } from './connection-tests.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

type Translate = (key: ModelsSettingsLocaleKey) => string
interface BillingView {
  readonly vendorRevision?: number
  readonly reviewRevision?: number
  readonly sources: Readonly<Partial<Record<'llm' | 'image' | 'video' | 'audio', CapabilitySource>>>
  readonly cloud: { readonly disabled?: true; readonly summary: string; readonly blocked: string | undefined; readonly revision: number }
  readonly failed: boolean
}

/** 全窗口共用一条来源订阅。尚未收到的来源不推断为自备密钥。 */
export interface ModelBilling {
  readonly get: () => BillingView
  readonly subscribe: (notify: () => void) => () => void
  readonly DraftNotice: ComponentType
  readonly openModels: () => void
  readonly openAccount: () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    huaModelBilling: ModelBilling
  }
}

interface ChatProps {
  billing: ModelBilling & { openAssistant: () => void }
  t: Translate
}

function SourceMenu({ billing, t, dismiss }: ChatProps & { dismiss: () => void }) {
  const { cloud, sources: { llm }, failed } = useSyncExternalStore(billing.subscribe, billing.get)
  return <button type="button" role="menuitem" className={styles.sourceMenu}
    onClick={() => { dismiss(); billing.openAssistant() }}>
    <span>{t('changeSource')} · {t(llm === 'cloud' ? 'sourceCloud' : llm === 'byok' ? 'sourceByok' : failed ? 'loadError' : 'loading')}</span>
    {llm === 'cloud' && <span className={styles.listIntro}>{cloud.summary} · {t('tokenBilling')}</span>}
  </button>
}

type Block = (block: ComposerBlock) => () => void

interface DockActions {
  block: Block
  selectInitial: (provider: string) => void
}

function ChatDock({ directory, tests, ...props }: ChatProps & DockActions & {
  directory: ModelDirectory['store']; tests: ConnectionTests
}) {
  const { status, groups, routable } = useSyncExternalStore(fn => directory.subscribe(fn), () => directory.getSnapshot())
  const results = useSyncExternalStore(tests.subscribe, tests.getSnapshot)
  const verified = Object.entries(results).findLast(([id, result]) => result.status === 'success'
    && groups.some(group => group.id === `hua-${id}` && group.models.length > 0))
  const first = groups.find(group => group.models.length > 0)
  const initialProvider = verified && status === 'ready' ? `hua-${verified[0]}` : undefined
  return <ChatBilling {...props}
    resolving={routable === null && status !== 'error'}
    empty={(!first && status === 'ready') || (routable === null && status === 'error')}
    initialProvider={initialProvider} firstProvider={status === 'ready' ? first?.id : undefined}
    needsSelection={!!first && routable === false} />
}

function ChatBilling({ billing, t, block, resolving, empty, initialProvider, firstProvider, needsSelection, selectInitial }: ChatProps & Partial<DockActions> & {
  resolving?: boolean; empty?: boolean; initialProvider?: string | undefined; firstProvider?: string | undefined; needsSelection?: boolean
}) {
  const { cloud, sources: { llm }, failed } = useSyncExternalStore(billing.subscribe, billing.get)
  const pending = !failed && (!llm || (llm === 'byok' && resolving))
  const selectModel = !failed && llm === 'byok' && needsSelection
  const needsSetup = (llm === 'byok' && empty) || (cloud.disabled && llm === 'cloud')
  const provider = initialProvider ?? (cloud.disabled ? firstProvider : undefined)
  useEffect(() => {
    if (selectModel && provider) selectInitial?.(provider)
  }, [selectModel, provider, selectInitial])
  let reason: string | undefined
  if (failed) reason = t('loadError')
  else if (pending) reason = t('sourceLoading')
  else if (needsSetup) reason = t('noAssistantModel')
  else if (llm === 'cloud') reason = cloud.blocked
  else if (selectModel) reason = t('selectAssistantModel')
  // Refreshing the catalog still blocks submission. Locking the editor here would steal focus back from model search on unlock.
  const allowDraftEditing = selectModel || (llm === 'byok' && resolving) || (cloud.disabled && (needsSetup || pending))
  useLayoutEffect(() => {
    if (reason) return block?.(allowDraftEditing ? { reason, allowDraftEditing: true } : { reason })
  }, [block, reason, allowDraftEditing])
  if (pending || failed) {
    return <div className={styles.chatBilling} role="status">{reason}</div>
  }
  if (llm === 'byok' || cloud.disabled) {
    if (selectModel) return <div className={styles.chatBilling} data-dock="true" role="status">{reason}</div>
    if (needsSetup) return <div className={styles.chatBilling} data-dock="true">
      <button type="button" onClick={billing.openAssistant}>{t('setupAssistant')}</button>
    </div>
    return block ? null : <div className={styles.chatBilling}>
      <span>{t('sourceByok')}</span>
      <button type="button" onClick={billing.openAssistant}>{t('changeSource')}</button>
    </div>
  }
  return <div className={styles.chatBilling} data-dock={Boolean(block)}>
    <span>{[t('sourceCloud'), cloud.summary].join(' · ')}</span>
    {!reason && <span>{t('tokenBilling')}</span>}
    {cloud.blocked && <button type="button" onClick={billing.openAccount}>{t('accountSettings')}</button>}
    <button type="button" onClick={billing.openAssistant}>{t('changeSource')}</button>
  </div>
}

/**
 * 注册来源订阅、模型菜单和发送前的额度提示。
 * @param ctx - 已装配连接服务的客户端。账号插件可选。
 * @param tests - 设置页中各连接最近一次验证的结果。
 */
export function registerBilling(ctx: Context, tests: ConnectionTests): void {
  const t = ctx.locale.bind('settings.huaModels') as Translate
  const offline: BillingView['cloud'] = { disabled: true, summary: '', blocked: t('cloudCatalogUnavailable'), revision: 0 }
  let current: BillingView = { sources: {}, cloud: offline, failed: false }
  const listeners = new Set<() => void>()
  const publish = (next: BillingView) => {
    current = next
    for (const notify of listeners) notify()
  }
  const billing: ChatProps['billing'] = {
    get: () => current,
    DraftNotice: () => <ChatBilling billing={billing} t={t} />,
    subscribe: notify => { listeners.add(notify); return () => { listeners.delete(notify) } },
    openAssistant: () => { ctx.emit('settings/open-section', 'hua-models') },
    openModels: () => { ctx.emit('settings/open-section', 'hua-generation-models') },
    openAccount: () => { ctx.emit('settings/open-section', 'account') },
  }
  ctx.provide('huaModelBilling', billing)
  ctx.on('hua/models/connections-changed', () => { publish({ ...current, reviewRevision: (current.reviewRevision ?? 0) + 1 }) })
  ctx.inject(['huaCloudStatus'], scope => {
    const update = () => { publish({ ...current, cloud: scope.huaCloudStatus.get() }) }
    update()
    scope.effect(() => scope.huaCloudStatus.subscribe(update), 'hua-models: cloud status')
    scope.slots.inject('conversation.input.model.options', () => scope.slots.register({
      name: 'conversation.input.model.options', id: 'hua-model-source', order: 5, inject: () => ({ billing, t }),
    }, SourceMenu))
    return () => { publish({ ...current, cloud: offline }) }
  })
  ctx.effect(() => {
    const stream = ctx.remote.$stream({
      name: 'model sources', open: signal => ctx.remote.connections.followSources(signal),
      ended: () => new Error('Model source stream ended'),
    })
    const controller = new AbortController()
    void (async () => {
      for await (const frame of stream) {
        if (controller.signal.aborted) return
        const update = frame.value
        if ('source' in update) publish({ ...current, sources: { ...current.sources, [update.kind]: update.source } })
        else if (update.kind === 'vendors') publish({ ...current, vendorRevision: (current.vendorRevision ?? 0) + 1 })
        else publish({ ...current, reviewRevision: (current.reviewRevision ?? 0) + 1 })
        frame.accept()
      }
    })().catch((_error: unknown) => {
      if (!controller.signal.aborted) publish({ ...current, sources: {}, failed: true })
    })
    return () => { controller.abort(); void stream.dispose() }
  }, 'hua-models: sources')
  ctx.inject(['conversation', 'modelDirectories', 'sessions'], scope => {
    // A successful select can settle before the Session projection publishes the choice.
    const attempted = new WeakMap<ModelDirectory, string>()
    scope.slots.inject('conversation.input.dock', () => scope.slots.register({
      name: 'conversation.input.dock', id: 'hua-chat-billing', order: 90,
      inject: sessionId => ({
        billing, t, tests, directory: scope.modelDirectories.directoryFor(sessionId).store,
        selectInitial(provider: string) {
          const directory = scope.modelDirectories.directoryFor(sessionId)
          const state = directory.store.getSnapshot()
          if (state.status !== 'ready' || state.routable !== false || state.pending) return
          // A failed preview request recorded the disabled profile default as its last used model.
          const legacyDefault = current.cloud.disabled && state.current?.provider === 'deepseek-official'
            && scope.sessions.subagentAddress(sessionId) === undefined
          if (!directory.usingDefault && !legacyDefault) return
          const model = state.groups.find(group => group.id === provider)?.models[0]
          if (!model || attempted.get(directory) === provider) return
          attempted.set(directory, provider)
          void directory.select({ provider, model: model.id })
        },
        block(owned: ComposerBlock) {
          const { blocks } = scope.conversation
          const store = blocks.storeFor(sessionId)
          if (!store.getSnapshot()) blocks.set(sessionId, owned)
          return () => { if (store.getSnapshot() === owned) blocks.set(sessionId, undefined) }
        },
      }),
    }, ChatDock))
  })
}
