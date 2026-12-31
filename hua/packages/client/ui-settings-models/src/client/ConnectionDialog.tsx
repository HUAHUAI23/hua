/** Dialog that adds a connection in three steps, edits a saved one, and shows the result of the test after saving. */

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type RefObject } from 'react'
import { endpointOperations } from '@hua/connections/types'
import type { ChatProbeInput, ChatProbeResult, ConnectionKind, ConnectionSettingsView, ConnectionVendorView, VendorModelView } from '@hua/connections/types'
import { IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  AdvancedSettings, Button, Dialog, Field, Notice, RadioCards, SecretInput, Select, Steps, TextInput,
} from '@hua/ui-kit/client'
import {
  AUTO_FORMAT, CUSTOM_FORMAT, NEW_CONNECTION_KINDS, addressHost, changesOrigin, createDraft, draftOffer, editDraft, formatChoices, formatName,
  defaultEndpoint, draftFormat, editEndpoint, hasAdvancedError, isCustomized, isDraftDirty, isModelRelay, knowsModels, modelChoices, uniqueName, validateDraft, vendorsFor,
  type ConnectionDraft, type ConnectionDraftErrors,
} from './connection-dialog-domain.ts'
import { mapUpsertErrorKey, type ConnectionUpsertPayload } from './connection-form-domain.ts'
import type { CapabilitySourceMap, ConnectionTestState } from './connection-health-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import { ChatModels } from './ChatModels.tsx'
import { PluginField } from './PluginField.tsx'
import { ModelPicker } from './ModelPicker.tsx'
import styles from './settings-models.module.css'

/** Saves faster than this never show the keychain authorization hint. */
const KEYCHAIN_HINT_DELAY_MS = 600
const DETAILS_STEP = 2

type Translate = (key: ModelsSettingsLocaleKey) => string
type Stage = 'form' | 'saving' | 'testing' | 'result'

/** Props for {@link ConnectionDialog}. */
export interface ConnectionDialogProps {
  readonly language: 'zh' | 'en'
  readonly probeChat: (input: ChatProbeInput) => Promise<ChatProbeResult>
  readonly initialModel?: string | undefined
  readonly customChatModels: (
    input: Pick<ConnectionUpsertPayload, 'id' | 'vendor' | 'upstream' | 'baseUrl' | 'models'>,
  ) => Promise<readonly string[]>
  /** Saved connection to edit; absent when adding one. */
  readonly connection?: ConnectionSettingsView | undefined
  /** 新增连接时预选的厂商。只有一种用途时直接进入连接信息。 */
  readonly initialVendor?: string | undefined
  /** Use selected first when adding a connection. */
  readonly defaultKind: ConnectionKind
  readonly vendors: readonly ConnectionVendorView[]
  /** Saved connections, so that a generated name differs from theirs. */
  readonly connections: readonly ConnectionSettingsView[]
  /** Where each use currently gets its models; a new connection for a cloud use is not used until switched. */
  readonly sources: CapabilitySourceMap
  readonly t: Translate
  readonly onSave: (payload: ConnectionUpsertPayload) => Promise<ConnectionSettingsView>
  /** Test a saved connection without starting a generation. Never rejects. */
  readonly onTest: (id: string) => Promise<ConnectionTestState>
  /** Make one use take its models from the person's own connections. */
  readonly onUseOwn: (kind: ConnectionKind) => void
  readonly onClose: () => void
}

function kindName(kind: ConnectionKind, t: Translate): string {
  switch (kind) {
    case 'llm': return t('useLlm')
    case 'image': return t('useImage')
    case 'video': return t('useVideo')
    case 'audio': return t('useAudio')
  }
}

function kindDescription(kind: typeof NEW_CONNECTION_KINDS[number], t: Translate): string {
  switch (kind) {
    case 'llm': return t('useLlmDescription')
    case 'image': return t('useImageDescription')
    case 'video': return t('useVideoDescription')
  }
}

function withoutSecrets(draft: ConnectionDraft): ConnectionDraft {
  return { ...draft, secret: '', ...(draft.secrets && { secrets: {} }) }
}

/** Name for a connection the person leaves unnamed. */
function automaticName(draft: ConnectionDraft, vendor: ConnectionVendorView | undefined, t: Translate): string {
  const parts = draft.channel === 'official'
    ? [vendor?.name, t(isModelRelay(vendor, draft.kind) ? 'channelRelayShort' : 'channelOfficial')]
    : [t('channelRelayShort'), addressHost(draft.baseUrl) || vendor?.name]
  return [...parts, kindName(draft.kind, t)].filter(Boolean).join(' · ')
}

/**
 * Render the connection dialog. Adding starts at the use; editing opens the connection details.
 * @param props - Vendors, the edited connection, and Host operations.
 * @returns The open dialog.
 */
export function ConnectionDialog({
  language, probeChat, initialModel, initialVendor, customChatModels, connection: initialConnection, defaultKind, vendors, connections, sources, t, onSave, onTest, onUseOwn, onClose,
}: ConnectionDialogProps) {
  const [connection, setConnection] = useState(initialConnection)
  const preset = useMemo(
    // 预选厂商来自生成模型页，不含对话用途。
    () => NEW_CONNECTION_KINDS.filter(kind => kind !== 'llm' && vendorsFor(vendors, kind).some(item => item.id === initialVendor)),
    [initialVendor, vendors],
  )
  const [opened] = useState(() => connection ? editDraft(vendors, connection)
    : createDraft(vendors, preset[0] ?? defaultKind, preset.length ? initialVendor : undefined))
  // The details step unmounts on Back and on the test result. Only saved choices start as explicit.
  const manualModels = useRef(new Map<string, boolean>(opened.models.map(id => [id, true])))
  const [draft, setDraft] = useState<ConnectionDraft>(() => initialModel
    ? { ...opened, addition: { id: initialModel, name: '', vision: false } } : opened)
  const [saved, setSaved] = useState(opened)
  const firstStep = defaultKind === 'llm' ? 1 : 0
  const [step, setStep] = useState(connection || preset.length === 1 ? DETAILS_STEP : firstStep)
  const [stage, setStage] = useState<Stage>('form')
  const [errors, setErrors] = useState<ConnectionDraftErrors>({})
  const [saveError, setSaveError] = useState<ModelsSettingsLocaleKey | undefined>()
  const [result, setResult] = useState<ConnectionTestState | undefined>()
  const [slow, setSlow] = useState(false)
  const content = useRef<HTMLDivElement>(null)
  const submitButton = useRef<HTMLButtonElement>(null)
  // Closing the dialog during a test leaves the test running for the list, but nothing here may change afterwards.
  const mounted = useRef(true)
  const closed = useCallback((): boolean => !mounted.current, [])
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // A keychain that needs authorization keeps the save pending until the person answers the system prompt.
  useEffect(() => {
    if (stage !== 'saving') return
    const timer = setTimeout(() => { setSlow(true) }, KEYCHAIN_HINT_DELAY_MS)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [stage])

  // After a step or stage change the control that had focus is gone or disabled. On opening, the dialog alone
  // would focus the first radio even when another one is chosen.
  const view = stage === 'form' ? `step-${step}` : stage
  const previousView = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (previousView.current === view) return
    previousView.current = view
    if (view === 'result') submitButton.current?.focus()
    else if (stage === 'form') {
      const start = content.current?.querySelector<HTMLElement>('[data-modal-autofocus]')
        ?? content.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')
      start?.focus()
    }
  }, [stage, view])

  const vendor = vendors.find(item => item.id === draft.vendor)
  const offer = draftOffer(vendors, draft)
  const defaultName = useMemo(
    () => connection?.upstream ?? uniqueName(
      automaticName(draft, vendor, t),
      connections.map(item => item.upstream),
    ),
    [connection, connections, draft, t, vendor],
  )

  const change = useCallback((patch: Partial<ConnectionDraft>): void => {
    setDraft(current => {
      const next = { ...current, ...patch }
      if (patch.baseUrl === undefined || patch.baseUrl === current.baseUrl) return next
      const previous = URL.parse(current.baseUrl)?.origin
      if (previous && previous !== 'null' && URL.parse(patch.baseUrl)?.origin === previous) return next
      return withoutSecrets(next)
    })
    // Editing a field withdraws its error. Whether a key is needed also depends on the address and channel.
    const moved = 'baseUrl' in patch || 'channel' in patch
    const formatChanged = 'format' in patch || 'customFormat' in patch || 'channel' in patch
    setErrors(current => Object.fromEntries(Object.entries(current)
      .filter(([field]) => !(field in patch) && !(field === 'secret' && 'secrets' in patch) && !(formatChanged && field === 'endpoints') && !(moved && (field === 'secret' || field === 'baseUrl')))))
    setSaveError(undefined)
  }, [])

  const save = useCallback(async (): Promise<void> => {
    const checked = validateDraft(draft, { vendors, connection, defaultName })
    if (!checked.ok) {
      setErrors(checked.errors)
      return
    }
    setErrors({})
    setSaveError(undefined)
    setStage('saving')
    let updated: ConnectionSettingsView
    try {
      updated = await onSave(checked.payload)
    } catch (error) {
      if (closed()) return
      setSaveError(mapUpsertErrorKey(error))
      setStage('form')
      return
    }
    if (closed()) return
    const clean = withoutSecrets(draft)
    // 对话等连接的返回地址已隐藏，弹窗内仍可用刚提交的中转地址判断同源。
    const masked = !endpointOperations(offer?.endpoints).length
    const knownAddress = masked && draft.channel === 'relay' && draft.baseUrl.trim()
    setConnection(knownAddress ? { ...updated, baseUrl: knownAddress } : updated)
    setDraft(clean)
    setSaved(clean)
    setStage('testing')
    const outcome = await onTest(updated.id)
    if (closed()) return
    setResult(outcome)
    setStage('result')
  }, [closed, connection, defaultName, draft, onSave, onTest, vendors])

  const failed = result?.status === 'error'
  const submit = useCallback((): void => {
    if (stage === 'result') {
      if (failed) setStage('form')
      else onClose()
    } else if (stage === 'form') {
      if (step < DETAILS_STEP) setStep(step + 1)
      else if (!draft.addition) void save()
    }
  }, [draft.addition, failed, onClose, save, stage, step])

  const switchChannel = useCallback((next: ConnectionDraft) => {
    setErrors({})
    setSaveError(undefined)
    setDraft(next)
  }, [])
  const chooseKind = useCallback((kind: ConnectionKind): void => {
    manualModels.current.clear()
    setDraft(createDraft(vendors, kind, preset.some(item => item === kind) ? initialVendor : undefined))
  }, [initialVendor, preset, vendors])
  const chooseVendor = useCallback((id: string): void => {
    manualModels.current.clear()
    setDraft(current => ({ ...createDraft(vendors, current.kind, id), addition: current.addition }))
  }, [vendors])
  const back = useCallback((): void => {
    setErrors({})
    setSaveError(undefined)
    setStep(current => current - 1)
  }, [])

  const adding = initialConnection === undefined
  const secondary = stage === 'result'
    ? failed ? <Button onClick={onClose}>{t('dialogKeep')}</Button> : null
    : !connection && step > firstStep
      ? <Button disabled={stage !== 'form'} onClick={back}>{t('dialogBack')}</Button>
      : <Button disabled={stage === 'saving'} onClick={onClose}>{t('kitCancel')}</Button>
  const submitLabel = stage === 'result' ? t(failed ? 'dialogReturn' : 'dialogDone')
    : t(step < DETAILS_STEP ? 'dialogContinue' : 'dialogSave')

  return (
    <Dialog
      banner={adding ? <Steps current={step - firstStep} labels={[t('stepUse'), t('stepVendor'), t('stepDetails')].slice(firstStep)} t={t} /> : undefined}
      busy={stage === 'saving'}
      description={t('dialogDescription')}
      dirty={stage === 'form' && isDraftDirty(draft, saved)}
      footer={(
        <>
          {secondary}
          <Button busy={stage === 'saving' || stage === 'testing'} disabled={step === DETAILS_STEP && !!draft.addition} ref={submitButton} type="submit" variant="primary">{submitLabel}</Button>
        </>
      )}
      onClose={onClose}
      onSubmit={submit}
      t={t}
      testId="connection-dialog"
      title={t(adding ? 'dialogCreateTitle' : 'dialogEditTitle')}
    >
      <div className={styles.connectionForm} ref={content}>
        {stage === 'result' && result && result.status !== 'testing' ? (
          <TestResult kind={draft.kind} onUseOwn={onUseOwn} result={result} source={sources[draft.kind]} t={t} />
        ) : step === 0 ? (
          <RadioCards
            aria-label={t('stepUse')}
            onChange={chooseKind}
            options={NEW_CONNECTION_KINDS.filter(kind => kind !== 'llm').map(kind => ({ value: kind, label: kindName(kind, t), description: kindDescription(kind, t) }))}
            value={draft.kind === 'audio' ? 'image' : draft.kind}
          />
        ) : step === 1 ? (
          <RadioCards
            aria-label={t('stepVendor')}
            onChange={chooseVendor}
            options={vendorsFor(vendors, draft.kind).map(item => ({
              value: item.id,
              label: item.name,
              ...(item.icon && { icon: <img alt="" height={24} src={item.icon} width={24} /> }),
              description: draftOffer(vendors, { kind: draft.kind, vendor: item.id })?.families ?? '',
            }))}
            value={draft.vendor}
          />
        ) : (
          <fieldset className={styles.connectionForm} disabled={stage !== 'form'}>
            <p className={styles.connectionSummary}>
              {vendor ? <><strong>{vendor.name}</strong><IconChevronRightOutlineRegular aria-hidden="true" size={14} /></> : null}
              <span>{kindName(draft.kind, t)}</span>
            </p>
            <Details
              switchChannel={switchChannel}
              language={language}
              manualModels={manualModels}
              probeChat={probeChat}
              customChatModels={customChatModels}
              change={change}
              connection={connection}
              defaultName={defaultName}
              draft={draft}
              errors={errors}
              offer={offer}
              t={t}
              vendor={vendor}
              vendors={vendors}
            />
            {saveError ? <Notice tone="error">{t(saveError)}</Notice> : null}
            {slow ? <Notice>{t('formKeychainPending')}</Notice> : null}
            {stage === 'testing' ? <Notice>{t('dialogTesting')}</Notice> : null}
          </fieldset>
        )}
      </div>
    </Dialog>
  )
}

function TestResult({ kind, result, source, t, onUseOwn }: {
  readonly kind: ConnectionKind
  readonly result: Exclude<ConnectionTestState, { status: 'testing' }>
  readonly source: CapabilitySourceMap[ConnectionKind]
  readonly t: Translate
  readonly onUseOwn: (kind: ConnectionKind) => void
}) {
  const use = useCallback((): void => { onUseOwn(kind) }, [kind, onUseOwn])
  return (
    <>
      <Notice testId="connection-test-result" tone={result.status === 'error' ? 'error' : 'info'}>{t(result.messageKey)}{result.diagnostic ? <bdi className={styles.connectionNote}>{result.diagnostic}</bdi> : null}</Notice>
      <p className={styles.connectionNote}>{t(result.status === 'error' ? 'dialogSavedAnyway' : 'dialogSaved')}</p>
      {result.status !== 'error' && source === 'cloud' ? (
        <Notice action={<Button onClick={use}>{t('dialogUseOwn')}</Button>}>
          {t('dialogCloudInUse').replace('{use}', kindName(kind, t))}
        </Notice>
      ) : null}
    </>
  )
}

function VisionOptions({ baseUrl, change, customChatModels, draft, id, upstream, t }: {
  readonly change: (patch: Partial<ConnectionDraft>) => void
  readonly customChatModels: ConnectionDialogProps['customChatModels']
  readonly draft: ConnectionDraft
  readonly id: string | undefined
  readonly baseUrl: string | undefined
  readonly upstream: string
  readonly t: Translate
}) {
  const { models, vendor, visionModels } = draft
  const [custom, setCustom] = useState<readonly string[] | null>([])
  useEffect(() => {
    let active = true
    setCustom([])
    void customChatModels({
      ...(id && { id }), ...(vendor && { vendor }), ...(baseUrl && { baseUrl }), upstream, models,
    }).then(
      result => { if (active) setCustom(result) },
      () => { if (active) setCustom(null) },
    )
    return () => { active = false }
  }, [customChatModels, id, vendor, baseUrl, upstream, models])

  if (custom === null) return <span role="alert">{t('fieldVisionError')}</span>
  if (!custom.length) return null
  return (
    <div aria-label={t('fieldVision')} className={styles.connectionAliases} role="group">
      <span className={styles.connectionFixedLabel}>{t('fieldVision')}</span>
      {custom.map(model => (
        <label className={styles.checkboxRow} key={model}>
          <input
            checked={visionModels.includes(model)}
            onChange={event => {
              change({ visionModels: event.target.checked ? [...visionModels, model] : visionModels.filter(item => item !== model) })
            }}
            type="checkbox"
          />
          <span className={styles.visionModel}>{model}</span>
        </label>
      ))}
    </div>
  )
}

function Details({ switchChannel, language, manualModels, probeChat, customChatModels, draft, errors, vendor, vendors, offer, connection, defaultName, t, change }: {
  readonly language: 'zh' | 'en'
  readonly switchChannel: (draft: ConnectionDraft) => void
  readonly manualModels: RefObject<Map<string, boolean>>
  readonly probeChat: ConnectionDialogProps['probeChat']
  readonly customChatModels: ConnectionDialogProps['customChatModels']
  readonly draft: ConnectionDraft
  readonly errors: ConnectionDraftErrors
  readonly vendor: ConnectionVendorView | undefined
  readonly vendors: readonly ConnectionVendorView[]
  readonly offer: ReturnType<typeof draftOffer>
  readonly connection: ConnectionSettingsView | undefined
  readonly defaultName: string
  readonly t: Translate
  readonly change: (patch: Partial<ConnectionDraft>) => void
}) {
  const errorText = (key: ModelsSettingsLocaleKey | undefined): string | undefined => key && t(key)
  const officialHost = offer?.baseUrl ? addressHost(offer.baseUrl) : ''
  const allowAll = knowsModels(offer)
  const relay = isModelRelay(vendor, draft.kind)
  const [owner] = useState(draft.vendor)
  const original = vendors.find(item => item.id === owner)
  const channelDrafts = useRef(new Map<string, ConnectionDraft>())
  const withVendor = (key: ModelsSettingsLocaleKey): string => t(key).replace('{vendor}', () => original?.name ?? '')
  const models = new Set(draftOffer(vendors, { vendor: owner, kind: draft.kind })?.models.map(model => model.id))
  const channels = [
    { value: 'official', label: t(isModelRelay(original, draft.kind) ? 'channelDefault' : 'channelOfficial'),
      description: withVendor('channelOfficialDescription') },
    { value: 'relay', label: t('channelRelay'), description: withVendor('channelRelayDescription') },
    ...(!connection && (draft.kind === 'image' || draft.kind === 'video') ? vendors.flatMap(item => {
      const other = item.offers.find(entry => entry.kind === draft.kind)
      if (item.id === owner || !other?.models.some(model => models.has(model.id) && model.id.startsWith(`${draft.kind}/${owner}/`))) return []
      return [{ value: 'plugin/' + item.id, label: item.name, description: other.families }]
    }) : []),
  ]
  const selectedChannel = draft.vendor === owner ? draft.channel : 'plugin/' + draft.vendor
  const chooseChannel = useCallback((value: string) => {
    if (value === selectedChannel) return
    const id = value.startsWith('plugin/') ? value.slice('plugin/'.length) : owner
    channelDrafts.current.set(selectedChannel, draft)
    switchChannel(channelDrafts.current.get(value) ?? {
      ...createDraft(vendors, draft.kind, id), channel: value === 'relay' ? 'relay' : 'official', addition: draft.addition,
    })
  }, [draft, owner, selectedChannel, switchChannel, vendors])
  const set = useMemo(() => {
    const text = (field: 'secret' | 'baseUrl' | 'name' | 'weight' | 'customFormat') =>
      (event: ChangeEvent<HTMLInputElement>): void => { change({ [field]: event.target.value }) }
    return {
      secret: text('secret'),
      baseUrl: text('baseUrl'),
      name: text('name'),
      weight: text('weight'),
      customFormat: text('customFormat'),
      models: (models: readonly string[]): void => {
        change({ models, visionModels: draft.visionModels.filter(model => models.includes(model)) })
      },
      format: (format: string): void => { change({ format }) },
    }
  }, [change, draft.visionModels])
  const setAlias = useCallback((model: string, name: string): void => {
    change({ aliases: { ...draft.aliases, [model]: name } })
  }, [change, draft.aliases])

  const changeSetting = useCallback((key: string, value: string) => {
    const secret = offer?.settings?.some(field => field.key === key && field.type === 'secret')
    if (secret) change({ secrets: { ...draft.secrets, [key]: value } })
    else change({ settings: { ...draft.settings, [key]: value } })
  }, [change, draft.secrets, draft.settings, offer])
  const desktop = 'dshDesktop' in globalThis
  const savedKey = connection && !changesOrigin(draft, connection) ? connection : undefined
  const secretHint = desktop ? 'fieldSecretHint' : 'fieldSecretWebHint'
  const keyHint = <span className={styles.connectionNote}>
    <span>{t(savedKey?.credentialConfigured ? 'fieldSecretSavedHint' : secretHint)}</span>
    {desktop ? null : <a className={styles.connectionLink} href="/auth" rel="noopener noreferrer" target="_blank">{t('credentialProtection')}</a>}
    {draft.channel === 'official' && vendor?.keyUrl
      ? <a className={styles.connectionLink} href={vendor.keyUrl} rel="noreferrer" target="_blank">{t('getKey')}</a>
      : null}
  </span>
  const modelField = (
    <Field error={errorText(errors.models)} hint={t(allowAll ? 'fieldModelsHint' : 'fieldModelsRequiredHint')} label={t('fieldModels')}>
      <ModelPicker
        allowAll={allowAll}
        allowCustom={!allowAll}
        choices={modelChoices(offer, draft.models)}
        onChange={set.models}
        t={t}
        value={draft.models}
      />
    </Field>
  )
  const renamed = draft.kind === 'llm' ? []
    : modelChoices(offer, draft.models).filter(model => draft.models.length === 0 || draft.models.includes(model.id))
  // Relays usually keep the vendor's path, so the example shows it on another host.
  const rules = offer?.endpoints
  const operations = draft.channel === 'relay' ? endpointOperations(rules) : []
  const endpointLabel = useCallback<Translate>(key => t(key === 'kitAdvanced' ? 'endpointSettings' : key), [t])
  const changeEndpoint = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const operation = endpointOperations(rules).find(key => key === event.target.name)
    if (operation) change({ endpoints: editEndpoint(draft, rules, operation, event.target.value) })
  }, [change, draft, rules])
  const address = URL.parse(draft.baseUrl.trim())
  const base = address && ['https:', 'http:'].includes(address.protocol) && !address.username && !address.password ? address : undefined
  const modelKey = renamed[0]?.id ?? ''
  const model = draft.aliases[modelKey]?.trim() || modelKey.split('/').at(-1) || ''
  const exampleUrl = `https://relay.example.com${(offer?.baseUrl ? URL.parse(offer.baseUrl)?.pathname : '/v1')?.replace(/\/$/u, '') ?? ''}`

  return (
    <>
      {offer?.baseUrl === undefined ? null : connection ? (
        <div className={styles.connectionFixed}>
          <span className={styles.connectionFixedLabel}>{t('fieldChannel')}</span>
          <span>{relay ? t('channelRelayShort') : channels.find(channel => channel.value === draft.channel)?.label}</span>
          <span className={styles.connectionNote}>{t('fieldChannelFixed')}</span>
        </div>
      ) : (
        <Field label={t('fieldChannel')}>
          <RadioCards layout={channels.length > 2 ? 'stack' : 'row'} onChange={chooseChannel} options={channels}
            value={selectedChannel} />
        </Field>
      )}

      {draft.channel === 'relay' ? (
        <Field
          error={errorText(errors.baseUrl)}
          hint={connection ? t(operations.length ? 'fieldRelayAddressHint' : 'fieldBaseUrlSavedHint') : t('fieldBaseUrlHint')}
          label={t('fieldBaseUrl')}
        >
          <TextInput
            autoComplete="off"
            data-modal-autofocus={!connection && offer?.baseUrl === undefined ? '' : undefined}
            inputMode="url"
            onChange={set.baseUrl}
            placeholder={connection?.baseUrl ?? exampleUrl}
            spellCheck={false}
            value={draft.baseUrl}
          />
        </Field>
      ) : null}

      <div className={styles.connectionKey}>
        {offer?.settings ? <>
          {offer.settings.map(field => <PluginField key={field.key} field={field}
            busy={false} change={changeSetting} lang={language} t={t} saved={!!savedKey?.credentialConfigured}
            focus={field.type === 'secret'} value={(field.type === 'secret' ? draft.secrets : draft.settings)?.[field.key] ?? ''} />)}
          {errors.settings && <Notice tone="error">{t(errors.settings)}</Notice>}
          {errors.secret && <Notice tone="error">{t(errors.secret)}</Notice>}
          {keyHint}
        </> : <Field
          error={errorText(errors.secret)}
          hint={keyHint}
          label={t('fieldSecret')}
        >
          <SecretInput
            data-modal-autofocus=""
            onChange={set.secret}
            placeholder={savedKey ? savedKey.maskedSecret ?? t('credentialMissing') : t('fieldSecretPlaceholder')}
            t={t}
            value={draft.secret}
          />
        </Field>}
        {draft.channel === 'official' ? (
          <p className={styles.connectionNote}>
            <span>{t(relay ? 'relayHost' : 'officialHost').replace('{host}', () => officialHost)}</span>
          </p>
        ) : null}
      </div>

      {draft.kind === 'llm' ? <>
        <ChatModels draft={draft} manual={manualModels} connection={connection} offer={offer} change={change} error={errors.models} probeChat={probeChat} t={t} />
        {draft.models.length > 0 ? (
          <VisionOptions
            baseUrl={draft.channel === 'relay' ? draft.baseUrl.trim() : connection ? undefined : offer?.baseUrl}
            change={change}
            customChatModels={customChatModels}
            draft={draft}
            id={connection?.id}
            upstream={draft.name.trim() || defaultName}
            t={t}
          />
        ) : null}
      </> : !allowAll && modelField}

      {operations.length > 0 ? (
        <AdvancedSettings
          customized={operations.some(operation => draft.endpoints[operation]?.trim())}
          invalid={!!errors.endpoints}
          t={endpointLabel}
        >
          <p className={styles.connectionNote}>{t('endpointHint')}</p>
          {operations.map(operation => {
            const value = draft.endpoints[operation] ?? ''
            const fallback = base ? defaultEndpoint(base, rules, operation, modelKey.split('/').at(-1) ?? '') : ''
            const custom = value.trim()
            const preview = base && custom ? base.origin + custom : fallback
            const encoded = custom ? model.split('/').map(encodeURIComponent).join('/') : encodeURIComponent(model)
            return (
              <Field
                key={operation}
                label={t(operation)}
                hint={preview ? <bdi className={styles.connectionNote}>{model ? preview.replaceAll('{model}', () => encoded) : preview}</bdi> : undefined}
              >
                <TextInput
                  autoComplete="off"
                  name={operation}
                  onChange={changeEndpoint}
                  placeholder={base ? fallback.slice(base.origin.length) : '/'}
                  spellCheck={false}
                  value={value}
                />
              </Field>
            )
          })}
          {errors.endpoints ? <Notice tone="error">{t(errors.endpoints)}</Notice> : null}
        </AdvancedSettings>
      ) : null}
      <AdvancedSettings customized={isCustomized(draft, offer, connection?.upstream)} invalid={hasAdvancedError(errors, offer)} t={t}>
        <Field
          error={errorText(errors.name)}
          hint={t(connection ? 'fieldNameSavedHint' : 'fieldNameHint').replace('{name}', () => defaultName)}
          label={t('fieldName')}
        >
          <TextInput autoComplete="off" onChange={set.name} placeholder={defaultName} value={draft.name} />
        </Field>
        {draft.kind !== 'llm' && allowAll ? modelField : null}
        {renamed.length > 0 ? (
          <div aria-label={t('fieldAliases')} className={styles.connectionAliases} role="group">
            <span className={styles.connectionFixedLabel}>{t('fieldAliases')}</span>
            <span className={styles.connectionNote}>{t('fieldAliasesHint')}</span>
            {renamed.map(model => (
              <AliasField
                error={errorText(errors.aliases?.[model.id])}
                key={model.id}
                model={model}
                onChange={setAlias}
                value={draft.aliases[model.id] ?? ''}
              />
            ))}
          </div>
        ) : null}
        {draft.kind === 'image' || draft.kind === 'video' ? null : (
          <Field error={errorText(errors.weight)} hint={t('fieldWeightHint')} label={t('fieldWeight')}>
            <TextInput inputMode="numeric" onChange={set.weight} value={draft.weight} />
          </Field>
        )}
        <Field
          error={draft.format === CUSTOM_FORMAT ? undefined : errorText(errors.format)}
          hint={t('fieldFormatHint')}
          label={t('fieldFormat')}
        >
          <Select
            onChange={set.format}
            options={[
              ...(offer ? [{
                value: AUTO_FORMAT,
                label: t('formatAuto').replace('{format}', () => formatName(draftFormat(offer, { ...draft, format: AUTO_FORMAT }), vendors)),
              }] : []),
              ...formatChoices(vendors, draft.kind).map(format => ({ value: format, label: formatName(format, vendors) })),
              { value: CUSTOM_FORMAT, label: t('formatCustom') },
            ]}
            value={draft.format}
          />
        </Field>
        {draft.format === CUSTOM_FORMAT ? (
          <Field error={errorText(errors.format)} label={t('fieldCustomFormat')}>
            <TextInput
              autoComplete="off"
              onChange={set.customFormat}
              placeholder="openai-compatible"
              spellCheck={false}
              value={draft.customFormat}
            />
          </Field>
        ) : null}
      </AdvancedSettings>
    </>
  )
}

function AliasField({ model, value, error, onChange }: {
  readonly model: VendorModelView
  readonly value: string
  readonly error: string | undefined
  readonly onChange: (model: string, name: string) => void
}) {
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => { onChange(model.id, event.target.value) }, [model.id, onChange])
  return (
    <Field error={error} label={model.name}>
      <TextInput autoComplete="off" onChange={change} placeholder={model.id.split('/').at(-1)} spellCheck={false} value={value} />
    </Field>
  )
}
