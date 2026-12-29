/** Dynamic ModelSpec composer panel with Run and Cancel actions for video and image generation nodes. */

import { generationPause } from '@hua/ui-kit/client'
import { downstreamNodes, extractErrorCode, RunEstimate, useNodeQuote, useRunPrice } from './run-price.tsx'
import { useAssetNames, usePromptAssets } from './asset-names.ts'
import { Button, Dialog, TextArea } from '@hua/ui-kit/client'
import { IconChevronDownOutlineRegular, IconFullscreenOutlineRegular, IconLoadingOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react'
import type { GenerationModelOption } from '../types.ts'
import type { CanvasNode } from '@hua/contracts'
import type { CanvasComposerProps, CanvasTranslate } from './node-registry.ts'
import { isSettledNodeRunStatus, stoppedLocally } from './node-runtime.ts'
import { videoMediaRules } from '../model-media.ts'
import { ModelControls, ModelPicker } from './model-toolbar.tsx'
import type { GenerationNodeParams } from './model-params-form.tsx'
import { generationReadiness, paramsForMedia, supportsNodeMedia } from './generation-readiness.ts'
import { reconcileModelParams, type ModelParamValidationResult } from './model-params.ts'
import { useMediaSlots } from './media-slots.tsx'
import css from './surface.module.css'

type GenerationNodeData = Extract<CanvasNode['data'], { nodeType: 'video_generation' | 'image_generation' }>

const noSubscription = () => () => {}
const noSnapshot = () => undefined

/**
 * Map a flow or generation error code to a localized user-facing message.
 * @param error - Thrown error or runtime errorCode.
 * @param t - Translator bound to huaFlow.
 * @param isVideo - True for video_generation nodes, false for image_generation nodes.
 * @returns Localized diagnostic string.
 */
export function localizeGenerationError(error: unknown, t: CanvasTranslate, isVideo: boolean): string {
  const code = typeof error === 'string' ? error : extractErrorCode(error)
  if (code === 'HUA_CANVAS_MEDIA_UPLOADING') return t('importingMedia')
  if (code === 'HUA_CANVAS_SAVE_FAILED') return t('failed')
  if (code === 'HUA_FLOW_STATE_SYNC_PENDING') return t('syncingRunState')
  if (code === 'HUA_FLOW_STATE_SYNC_FAILED') return t('runStateSyncFailed')
  if (code === 'HUA_FLOW_UNKNOWN_CONFIRMATION_REQUIRED' || code === 'HUA_TASK_SUBMISSION_UNKNOWN') {
    return t('unknownRetryWarning')
  }
  if (code === 'HUA_FLOW_UPSTREAM_FAILED') return t('upstreamFailed')
  if (code === 'HUA_FLOW_CYCLE') return t('flowCycleError')
  if (code === 'HUA_FLOW_NO_OUTPUT') return t('flowNoOutput')
  if (code === 'HUA_FLOW_STORAGE_FAILED') return t('flowStorageFailed')
  if (code === 'HUA_TASK_DEADLINE_EXCEEDED') return t('taskDeadlineExceeded')
  if (code === 'HUA_TASK_DOWNLOAD_FAILED') return t('taskDownloadFailed')
  if (
    code === 'HUA_TASK_DOWNLOAD_RECOVERY_UNAVAILABLE'
    || code === 'HUA_TASK_STATE_CONFLICT'
    || code === 'HUA_TASK_NOT_FOUND'
  ) {
    return t('taskDownloadRecoveryFailed')
  }
  if (code === 'HUA_TASK_RESULT_EXPIRED') return t('taskResultExpired')
  if (code === 'HUA_TASK_CANCELLED') return t('cancelled')
  if (code === 'HUA_GEN_CONNECTION_MISSING') return t('noConnection')
  if (code === 'HUA_GEN_REFERENCE_VIDEO_REQUIRES_HTTPS') return t('referenceVideoRequiresHttps')
  if (code === 'HUA_GEN_INVALID_CONFIG' || code === 'HUA_FLOW_INPUT_UNSUPPORTED' || code === 'HUA_FLOW_INPUT_LIMIT') {
    return t('invalidParams')
  }
  if (code === 'HUA_GEN_MODEL_NOT_FOUND') return t('modelUnavailable')
  return t(isVideo ? 'videoFailed' : 'taskError')
}

/**
 * Composer panel for video_generation and image_generation nodes driven by ModelSpec UI metadata
 * and wired to ctx.flows.run({ nodeId }) and cancel(runId).
 * @param props - CanvasComposerProps.
 * @returns Composer section, or null when the node is not a generation node.
 */
export function GenerationComposer(props: CanvasComposerProps) {
  const {
    id,
    node,
    t,
    models = [],
    runtime,
    runStateSync = 'ready',
    onRetryRunStateSync,
    onRefreshModels,
    reconcileParams,
    validateParams,
    flows,
    onChangeNode,
    hasDownstream,
  } = props
  const [submitting, setSubmitting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [reconcilingModel, setReconcilingModel] = useState(false)
  const [localRunId, setLocalRunId] = useState<string | undefined>(undefined)
  const [localCancellingRunId, setLocalCancellingRunId] = useState<string | undefined>(undefined)
  const [confirmedUnknownKey, setConfirmedUnknownKey] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [schemaValidation, setSchemaValidation] = useState<{
    readonly key: string
    readonly result: ModelParamValidationResult
  } | undefined>(undefined)
  const activeNodeIdRef = useRef<typeof id | undefined>(id)
  activeNodeIdRef.current = id
  const runtimeRef = useRef(runtime)
  runtimeRef.current = runtime
  const reconcileSeqRef = useRef(0)

  useEffect(() => () => {
    activeNodeIdRef.current = undefined
  }, [])

  const data: GenerationNodeData | null = node.data.nodeType === 'video_generation' || node.data.nodeType === 'image_generation'
    ? node.data
    : null
  const continuation = props.edges?.some(edge => edge.target === id && edge.kind === 'continuation') ?? false
  const dataRef = useRef({ data, continuation, nodes: props.nodes })
  dataRef.current = { data, continuation, nodes: props.nodes }
  const isVideo = data?.nodeType === 'video_generation'
  const expectedKind = isVideo ? 'video' : 'image'
  const paramsSignature = useMemo(() => JSON.stringify(data?.params ?? {}), [data?.params])
  const selectedModelOption = useMemo(
    () => (data?.model ? models.find(item => item.kind === expectedKind && item.key === data.model) : undefined),
    [data?.model, expectedKind, models],
  )
  const schemaValidationKey = selectedModelOption && data ? `${selectedModelOption.key}:${paramsSignature}` : undefined

  useEffect(() => {
    if (!validateParams || !selectedModelOption || !data || !schemaValidationKey) {
      setSchemaValidation(undefined)
      return
    }
    let cancelled = false
    void Promise.resolve(validateParams(selectedModelOption.key, data.params))
      .then(result => {
        if (!cancelled) {
          setSchemaValidation({ key: schemaValidationKey, result })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSchemaValidation(undefined)
        }
      })
    return () => {
      cancelled = true
    }
  }, [validateParams, selectedModelOption, data, schemaValidationKey])

  const activeSchemaValidation = schemaValidation && schemaValidation.key === schemaValidationKey
    ? schemaValidation.result
    : null

  const readiness = useMemo(
    () => generationReadiness(node, models, activeSchemaValidation, props.nodes, props.edges),
    [activeSchemaValidation, node, models, props.nodes, props.edges],
  )
  const availableModels = readiness?.availableModels ?? []
  const selectedModel = readiness?.selectedModel

  useEffect(() => {
    reconcileSeqRef.current += 1
    setActionError(undefined)
    setAssetMenuOpen(false)
    setPromptDialogOpen(false)
    setLocalRunId(undefined)
    setLocalCancellingRunId(undefined)
    setConfirmedUnknownKey(undefined)
    setSubmitting(false)
    setCancelling(false)
    setReconcilingModel(false)
    setSchemaValidation(undefined)
  }, [id])

  useEffect(() => {
    if (localRunId) {
      if (runtime?.runId === localRunId && runtime.status !== undefined && isSettledNodeRunStatus(runtime.status)) {
        setLocalRunId(undefined)
      } else if (runtime?.runId && runtime.runId !== localRunId && runtime.status !== undefined && !isSettledNodeRunStatus(runtime.status)) {
        setLocalRunId(undefined)
      }
    }
    if (localCancellingRunId) {
      if (runtime?.runId === localCancellingRunId && runtime.status !== undefined && isSettledNodeRunStatus(runtime.status)) {
        setLocalCancellingRunId(undefined)
      } else if (runtime?.runId && runtime.runId !== localCancellingRunId && runtime.status !== undefined && !isSettledNodeRunStatus(runtime.status)) {
        setLocalCancellingRunId(undefined)
      }
    }
  }, [localCancellingRunId, localRunId, runtime?.runId, runtime?.status])

  const handleParamsChange = useCallback(
    (nextParams: GenerationNodeParams) => {
      if (!data) return
      setActionError(undefined)
      onChangeNode?.({ ...data, params: nextParams })
    },
    [data, onChangeNode],
  )

  const runtimeSettled = runtime?.status !== undefined && isSettledNodeRunStatus(runtime.status)
  const runtimeSupersededLocal = Boolean(
    localRunId !== undefined
    && runtime?.runId
    && runtime.runId !== localRunId
    && runtime.status !== undefined
    && !runtimeSettled,
  )
  const localRunActive = localRunId !== undefined && !runtimeSupersededLocal && !(
    runtime !== undefined
    && runtime.runId === localRunId
    && runtimeSettled
  )
  const activeRunId = localRunActive && runtime?.runId !== localRunId
    ? localRunId
    : (runtime?.runId ?? localRunId)
  const runtimeCancelling = runtime?.cancelling === true && !runtimeSettled
  const localCancelling = localCancellingRunId !== undefined
    && localCancellingRunId === activeRunId
    && !(runtime?.runId === localCancellingRunId && runtimeSettled)
  const isCancelling = cancelling || runtimeCancelling || localCancelling
  const runtimeBusy = runtime?.submitting === true
    || runtimeCancelling
    || (runtime?.status !== undefined && !isSettledNodeRunStatus(runtime.status))
  const busy = submitting || runtimeBusy || localRunActive || localCancelling
  const handleModelChange = useCallback((nextModel: GenerationModelOption) => {
    if (!data) return
    setActionError(undefined)
    const model = nextModel.key
    if (!reconcileParams) {
      const reconciled = reconcileModelParams(data.params, nextModel.ui)
      onChangeNode?.({
        ...data,
        model,
        params: paramsForMedia(data, nextModel, reconciled, continuation),
      })
      return
    }
    const targetId = id
    const requestSeq = ++reconcileSeqRef.current
    setReconcilingModel(true)
    void Promise.resolve(reconcileParams(model, data.params))
      .then(reconciled => {
        if (activeNodeIdRef.current !== targetId || reconcileSeqRef.current !== requestSeq) return
        const { data: latestData, continuation: continued, nodes } = dataRef.current
        if (!latestData || latestData.model !== data.model || JSON.stringify(latestData.params) !== paramsSignature) return
        if (!supportsNodeMedia(latestData, nextModel, nodes ?? [], continued)) return
        onChangeNode?.({
          ...latestData,
          model,
          params: paramsForMedia(latestData, nextModel, reconciled, continued),
        })
      })
      .catch((error: unknown) => {
        if (activeNodeIdRef.current !== targetId || reconcileSeqRef.current !== requestSeq) return
        setActionError(localizeGenerationError(error, t, isVideo))
      })
      .finally(() => {
        if (activeNodeIdRef.current === targetId && reconcileSeqRef.current === requestSeq) {
          setReconcilingModel(false)
        }
      })
  }, [continuation, data, id, isVideo, onChangeNode, paramsSignature, reconcileParams, t])

  const media = useMediaSlots(props, data, selectedModel?.capabilities, busy || reconcilingModel)
  const controlsDisabled = props.disabled || media.uploading || busy || reconcilingModel
  const compatibleModels = useMemo(() => data
    ? availableModels.filter(model => supportsNodeMedia(data, model, props.nodes ?? [], continuation))
    : availableModels, [availableModels, continuation, data, props.nodes])
  const incompatible = selectedModel && !compatibleModels.includes(selectedModel)
  const fallback = incompatible ? compatibleModels.find(model => model.hasConnection !== false) : undefined
  const attempted = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!fallback) {
      attempted.current = undefined
      return
    }
    const key = JSON.stringify([id, data?.model, data?.mediaSlots, continuation, fallback.key])
    if (controlsDisabled || !onChangeNode || attempted.current === key) return
    attempted.current = key
    handleModelChange(fallback)
  }, [continuation, controlsDisabled, data, fallback, handleModelChange, id, onChangeNode])

  const names = useAssetNames()
  const promptAssets = usePromptAssets()
  const promptTextareaRef = useRef<HTMLTextAreaElement>(null)
  const promptSelectionRef = useRef<{ start: number; end: number } | undefined>(undefined)
  const [assetMenuOpen, setAssetMenuOpen] = useState(false)
  const [promptDialogOpen, setPromptDialogOpen] = useState(false)
  const closeAssetMenu = useCallback(() => { setAssetMenuOpen(false) }, [])
  const closePromptDialog = useCallback(() => { setPromptDialogOpen(false) }, [])
  // Keep typed prefixes unquoted while the parent echoes the encoded prompt.
  const [edit, setEdit] = useState<{
    id: typeof id
    names: typeof names
    before: string
    stored: string
    shown: string
  }>()
  const [focused, setFocused] = useState(false)
  const [paramConflict, setParamConflict] = useState(false)
  const [conflict, setConflict] = useState(false)
  const changed = edit && edit.before !== data?.prompt && edit.stored !== data?.prompt
  if (edit && (edit.id !== id || (edit.names !== names && !focused && !conflict))) {
    setEdit(undefined)
    setConflict(false)
  } else if (changed && !conflict) {
    if (focused) setConflict(true)
    else setEdit(undefined)
  } else if (edit && !changed && edit.before !== data?.prompt) {
    setEdit({ ...edit, before: edit.stored })
    setConflict(false)
  }
  const billing = props.billing
  const view = useSyncExternalStore(billing?.subscribe ?? noSubscription, billing?.get ?? noSnapshot)
  const source = view?.sources[expectedKind] ?? selectedModel?.source
  const cloud = source === 'cloud'
  const switching = Boolean(selectedModel?.source && source !== selectedModel.source)
  const blocked = view?.failed || switching || (cloud && (!view || view.cloud.blocked !== undefined))
  const key = cloud && !blocked && !busy && data && readiness?.canRun
    ? JSON.stringify([id, view?.cloud.revision, schemaValidationKey, data.prompt, data.mediaSlots, continuation])
    : undefined
  const price = useNodeQuote(props, key, useMemo(() => [id], [id]))
  const downstream = useMemo(() => hasDownstream && flows?.runDownstream && props.nodes && props.edges
    ? downstreamNodes(id, props.nodes, props.edges) : [], [hasDownstream, flows, id, props.nodes, props.edges])
  const downstreamPrice = useRunPrice(props, downstream, t, props.edges)
  const [preview, setPreview] = useState<{ amount: number; currency: string } | null>()
  const estimate = flows?.estimate
  const readyToPrice = !cloud && !blocked && !!data?.prompt.trim() && !!selectedModel && !busy
  useEffect(() => {
    setPreview(undefined)
    if (!estimate || !readyToPrice) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void estimate(id, controller.signal).then(
        value => { if (!controller.signal.aborted) setPreview(value) },
        () => { if (!controller.signal.aborted) setPreview(null) },
      )
    }, 300)
    return () => { clearTimeout(timer); controller.abort() }
  }, [estimate, id, readyToPrice, schemaValidationKey, data?.prompt])

  const currentPrompt = data ? (edit?.shown ?? names.display(data.prompt)) : ''
  const handleSelectAssetRef = useCallback((refKey: string) => {
    setAssetMenuOpen(false)
    if (!data || !onChangeNode || !promptAssets || busy || props.disabled) return
    const chosen = promptAssets.find(item => item.refKey === refKey)
    if (!chosen) return
    const token = names.display('@' + chosen.refKey)
    const sel = promptSelectionRef.current ?? {
      start: currentPrompt.length,
      end: currentPrompt.length,
    }
    const start = Math.max(0, Math.min(sel.start, currentPrompt.length))
    const end = Math.max(start, Math.min(sel.end, currentPrompt.length))
    const beforeText = currentPrompt.slice(0, start)
    const afterText = currentPrompt.slice(end)
    const lead = beforeText.length > 0 && !/\s$/u.test(beforeText) ? ' ' : ''
    const trail = afterText.length > 0 && !/^\s/u.test(afterText) ? ' ' : ''
    const inserted = `${lead}${token}${trail}`
    const shown = `${beforeText}${inserted}${afterText}`
    const nextCaret = beforeText.length + inserted.length
    promptSelectionRef.current = { start: nextCaret, end: nextCaret }
    setActionError(undefined)
    const stored = names.encode(shown).text
    setEdit({ id, names, before: data.prompt, stored, shown })
    onChangeNode({ ...data, prompt: stored })
    requestAnimationFrame(() => {
      promptTextareaRef.current?.focus({ preventScroll: true })
      promptTextareaRef.current?.setSelectionRange(nextCaret, nextCaret)
    })
  }, [busy, currentPrompt, data, id, names, onChangeNode, promptAssets, props.disabled])

  const handleDialogPromptChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    if (!data || !onChangeNode) return
    setActionError(undefined)
    const shown = event.target.value
    const stored = names.encode(shown).text
    setEdit({ id, names, before: data.prompt, stored, shown })
    onChangeNode({ ...data, prompt: stored })
  }, [data, id, names, onChangeNode])

  if (!data) return null
  const prompt = currentPrompt
  const { choices } = names.encode(prompt)
  const modelPaused = generationPause(runtime)
  const busyStatusLabel = isCancelling
    ? 'cancelling'
    : submitting || runtime?.submitting
      ? 'submitting'
      : (runtime?.status !== undefined && !isSettledNodeRunStatus(runtime.status) && (!localRunActive || runtime.runId === localRunId))
        ? runtime.status
        : 'running'
  const hasConnection = readiness?.hasConnection ?? true
  const paramsValid = readiness?.paramsValid ?? false
  const runStateReady = runStateSync === 'ready'
  const unknownRunKey = runtime?.status === 'unknown' ? `${id}:${runtime.runId ?? 'unknown'}` : undefined
  const isUnknownUnconfirmed = Boolean(
    !busy && unknownRunKey && !runtime?.unknownConfirmed && confirmedUnknownKey !== unknownRunKey,
  )
  const mediaError = media.error ?? (readiness?.mediaIssue && t(readiness.mediaIssue))
  const canRun = !conflict && !paramConflict && !choices.length && !controlsDisabled && !blocked && (!cloud || Boolean(price.quote))
    && runStateReady && !isUnknownUnconfirmed && Boolean(flows) && (readiness?.canRun ?? false)

  const localOnly = stoppedLocally(runtime)
  const runtimeErrorMessage = runtime?.status === 'failed' || runtime?.error || runtime?.errorCode
    ? (runtime.errorCode
      ? localizeGenerationError(runtime.errorCode, t, isVideo)
      : runtime.error || t(isVideo ? 'videoFailed' : 'taskError'))
    : undefined

  const handleConfirmUnknown = () => {
    if (!unknownRunKey) return
    setActionError(undefined)
    setConfirmedUnknownKey(unknownRunKey)
    flows?.confirmUnknown?.({
      nodeId: id,
      ...(runtime?.runId !== undefined ? { runId: runtime.runId } : {}),
    })
  }

  const handleRun = async (downstream = false) => {
    if (!canRun || !flows || (price.quote && price.quote.expiresAt <= Date.now())) return
    const targetId = id
    const runtimeBeforeSubmit = runtimeRef.current
    setActionError(undefined)
    setSubmitting(true)
    try {
      if (validateParams && selectedModel) {
        const checked = activeSchemaValidation ?? await validateParams(selectedModel.key, data.params)
        if (!checked.valid) {
          if (activeNodeIdRef.current === targetId) {
            if (schemaValidationKey) {
              setSchemaValidation({ key: schemaValidationKey, result: checked })
            }
            setActionError(t('invalidParams'))
          }
          return
        }
      }
      if (downstream && !downstreamPrice.ready()) return
      const runHandle = downstream && flows.runDownstream
        ? await flows.runDownstream({ nodeId: targetId })
        : await flows.run({ nodeId: targetId })
      if (activeNodeIdRef.current === targetId) {
        const latest = runtimeRef.current
        const supersededByLatest = Boolean(
          latest?.runId
          && latest.runId !== runHandle.id
          && (
            latest.runId !== runtimeBeforeSubmit?.runId
            || (latest.status !== undefined && !isSettledNodeRunStatus(latest.status))
            || (runHandle.createdAt !== undefined && latest.createdAt !== undefined && runHandle.createdAt <= latest.createdAt)
          ),
        )
        const alreadySettled = latest?.runId === runHandle.id
          && latest.status !== undefined
          && isSettledNodeRunStatus(latest.status)
        if (!supersededByLatest && !alreadySettled) {
          setLocalRunId(runHandle.id)
        }
      }
    } catch (error) {
      if (activeNodeIdRef.current === targetId) {
        setActionError(localizeGenerationError(error, t, isVideo))
      }
    } finally {
      if (activeNodeIdRef.current === targetId) {
        setSubmitting(false)
      }
    }
  }

  const handleCancel = async () => {
    if (!flows || !activeRunId || isCancelling) return
    const targetId = id
    const runIdToCancel = activeRunId
    setActionError(undefined)
    setCancelling(true)
    try {
      await flows.cancel(runIdToCancel)
      if (activeNodeIdRef.current === targetId) {
        setLocalCancellingRunId(runIdToCancel)
      }
    } catch (error) {
      if (activeNodeIdRef.current === targetId) {
        setActionError(localizeGenerationError(error, t, isVideo))
      }
    } finally {
      if (activeNodeIdRef.current === targetId) {
        setCancelling(false)
      }
    }
  }

  return (
    <section className={css.composer} aria-label={data.title} data-testid="generation-composer" data-node-type={data.nodeType}>

      {availableModels.length === 0 && (
        <p className={css.inspectorAlert} role="alert" data-testid="inspector-no-model-alert">
          {t(isVideo ? 'noVideoModel' : 'noModel')}
        </p>
      )}

      <form
        onSubmit={event => {
          event.preventDefault()
          void handleRun()
        }}
      >
        {conflict && edit ? <div className={css.promptConflict} role="status">
          <span>{t('newerPrompt')}</span>
          <q title={names.display(data.prompt)}>{names.display(data.prompt)}</q>
          <button type="button" disabled={busy || props.disabled || !onChangeNode} onClick={() => {
            setConflict(false)
            setEdit({ ...edit, before: data.prompt })
            onChangeNode?.({ ...data, prompt: edit.stored })
          }}>{t('keepPrompt')}</button>
          <button type="button" onClick={() => {
            setConflict(false)
            setEdit(undefined)
          }}>{t('viewPrompt')}</button>
        </div> :
        <div className={css.promptHeading}>
          <strong>{t('prompt')}</strong>
          <span title={data.title}>{data.title}</span>
          {onChangeNode && (
            <div className={css.promptHeadingActions}>
              {promptAssets !== undefined && (
                <Menu
                  portal
                  autoFocus
                  open={assetMenuOpen}
                  side="top"
                  onClose={closeAssetMenu}
                  onSelect={handleSelectAssetRef}
                  items={promptAssets.length > 0
                    ? promptAssets.map(asset => ({
                        id: asset.refKey,
                        label: `${names.display('@' + asset.refKey)} · ${t(asset.type === 'character' ? 'assetCharacter' : asset.type === 'scene' ? 'assetScene' : 'assetProp')}`,
                      }))
                    : [{ id: '__empty__', label: t('noStoryAssets'), disabled: true }]}
                  anchor={
                    <button
                      type="button"
                      className={css.promptActionButton}
                      data-action="insert-asset-ref"
                      aria-label={t('insertAssetRef')}
                      title={t('insertAssetRef')}
                      aria-haspopup="menu"
                      aria-expanded={assetMenuOpen}
                      disabled={busy || props.disabled}
                      onPointerDown={() => {
                        const el = promptTextareaRef.current
                        if (el && document.activeElement === el) {
                          promptSelectionRef.current = { start: el.selectionStart, end: el.selectionEnd }
                        }
                      }}
                      onClick={() => { setAssetMenuOpen(value => !value) }}
                    >
                      {t('insertAssetRef')}
                    </button>
                  }
                />
              )}
              <button
                type="button"
                className={css.promptActionButton}
                data-action="expand-prompt"
                aria-label={t('expandPrompt')}
                title={t('expandPrompt')}
                disabled={busy || props.disabled}
                onClick={() => { setPromptDialogOpen(true) }}
              >
                <IconFullscreenOutlineRegular size={14} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>}
        <div className={css.composeBody} {...media.handlers}>
          {media.content}
          <textarea ref={promptTextareaRef} aria-label={t('prompt')} placeholder={t(isVideo ? 'composeVideo' : 'composeImage')}
            disabled={busy || props.disabled} value={prompt}
            onFocus={() => {
              setFocused(true)
              setEdit(current => current ?? { id, names, before: data.prompt, stored: data.prompt, shown: prompt })
            }}
            onBlur={event => {
              promptSelectionRef.current = {
                start: event.currentTarget.selectionStart,
                end: event.currentTarget.selectionEnd,
              }
              setFocused(false)
            }}
            onSelect={event => {
              promptSelectionRef.current = {
                start: event.currentTarget.selectionStart,
                end: event.currentTarget.selectionEnd,
              }
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                event.preventDefault()
                event.currentTarget.form?.requestSubmit()
              }
            }}
            onChange={event => {
              setActionError(undefined)
              const shown = event.target.value
              promptSelectionRef.current = {
                start: event.currentTarget.selectionStart,
                end: event.currentTarget.selectionEnd,
              }
              const stored = names.encode(shown).text
              if (conflict && edit) {
                setEdit({ ...edit, stored, shown })
                return
              }
              setEdit({ id, names, before: data.prompt, stored, shown })
              onChangeNode?.({ ...data, prompt: stored })
            }} />
        </div>
        {choices.length > 0 && <p role="alert" className={css.inspectorAlert}>{t('ambiguousAsset')} {choices.join(' / ')}</p>}
        {media.uploading && <p className={css.inspectorStatus} role="status">{t('importingMedia')}</p>}
        {mediaError && (
          <p className={css.inspectorAlert} role="alert">{mediaError}</p>
        )}
        {readiness?.modelUnavailable && (
          <p className={css.inspectorAlert} role="alert" data-testid="inspector-model-unavailable">{t('modelUnavailable')}</p>
        )}
        {availableModels.length > 0 && !data.model && (
          <small className={css.inspectorHint} data-testid="inspector-missing-model">{t('missingModel')}</small>
        )}
        {selectedModel && !paramsValid && (
          <p className={css.inspectorAlert} role="alert" data-testid="inspector-invalid-params">
            {t('invalidParams')}
          </p>
        )}

        {selectedModel && !hasConnection && (
          <p className={css.inspectorAlert} role="alert" data-testid="inspector-no-connection">
            {t('noConnection')}
          </p>
        )}

        {selectedModel && !hasConnection && onRefreshModels && (
          <button
            type="button"
            className={css.cancelButton}
            data-testid="inspector-recheck-connection"
            onClick={onRefreshModels}
          >
            {t('recheckConnection')}
          </button>
        )}

        {runStateSync === 'syncing' && !busy && (
          <p className={css.inspectorStatus} role="status" data-testid="inspector-run-state-syncing">
            {t('syncingRunState')}
          </p>
        )}

        {runStateSync === 'failed' && (
          <div className={css.inspectorAlert} role="alert" data-testid="inspector-run-state-sync-failed">
            <span>{t('runStateSyncFailed')}</span>
            {onRetryRunStateSync && (
              <button
                type="button"
                className={css.cancelButton}
                data-testid="inspector-retry-run-state-sync"
                onClick={onRetryRunStateSync}
              >
                {t('retrySync')}
              </button>
            )}
          </div>
        )}

        {isUnknownUnconfirmed && (
          <p className={css.inspectorAlert} role="alert" data-testid="inspector-unknown-warning">
            {t('unknownRetryWarning')}
          </p>
        )}

        {(actionError || runtimeErrorMessage) && (
          <p className={css.inspectorAlert} role="alert" data-testid="inspector-error">
            {actionError ?? (localOnly ? t('pollingStopped') : runtimeErrorMessage)}
          </p>
        )}

        {busy && (
          <p className={css.inspectorStatus} role="status" data-testid="inspector-status">
            {t(modelPaused ?? busyStatusLabel)}
          </p>
        )}

        {source && <div className={css.billing}>
          <span>{view?.failed ? t('sourceFailed') : cloud
            ? [t('sourceCloud'), view?.cloud.summary].filter(Boolean).join(' · ')
            : t('sourceOwn')}</span>
          {cloud && !blocked && <span>{t('sendsMedia')}</span>}
          {cloud && view?.cloud.blocked && <button type="button" onClick={billing?.openAccount}>{t('accountSettings')}</button>}
          {billing && <button type="button" onClick={billing.openModels}>{t('switchSource')}</button>}
          {price.error && <><span role="alert">{price.error}</span>
            <button type="button" onClick={price.retry}>{t('retryPrice')}</button></>}
        </div>}
        <div className={css.composeToolbar}>
          <ModelPicker models={compatibleModels} selected={selectedModel} unavailable={readiness?.modelUnavailable} disabled={controlsDisabled}
            t={t} onSelect={handleModelChange} />
          {selectedModel && <ModelControls key={selectedModel.key} ui={selectedModel.ui} values={data.params}
            personGeneration={videoMediaRules(data.mediaSlots, selectedModel.key, continuation).personGeneration}
            disabled={controlsDisabled} t={t} onChange={handleParamsChange} onConflictChange={setParamConflict} />}
          {props.sendToAgent && <button type="button" aria-label={t('sendToAgent')} title={t('sendToAgent')}
            data-action="reference-agent" onClick={props.sendToAgent}>@</button>}
          <div className={css.inspectorActions}>
            {price.label && <span className={css.estimate} role="status">{price.label}</span>}
            {busy && !modelPaused && <button type="button" disabled className={css.run} aria-label={t('running')}>
              <IconLoadingOutlineRegular size={18} />
            </button>}
            {busy ? (
              <button
                type="button"
                className={css.cancelButton}
                data-testid="node-cancel-button"
                disabled={!activeRunId || !flows || isCancelling || modelPaused === 'modelPendingReceipt'}
                onClick={() => {
                  void handleCancel()
                }}
              >
                {t(modelPaused === 'modelAccepted' ? 'stopTracking' : 'cancel')}
              </button>
            ) : (
              <>
                {isUnknownUnconfirmed && (
                  <button
                    type="button"
                    className={css.cancelButton}
                    data-testid="node-confirm-unknown-button"
                    onClick={handleConfirmUnknown}
                  >
                    {t('confirmUnknownRetry')}
                  </button>
                )}
                {!cloud && preview === null && <small>{t('nodeUnpriced')}</small>}
                {!cloud && preview?.currency === 'UNPRICED' && <small>{t('nodePriceUnknown')}</small>}
                {!cloud && preview && preview.currency !== 'UNPRICED' && <small>{t('nodeEstimate')} {preview.amount} {preview.currency === 'HUA_CREDIT' ? t('nodeCredits') : preview.currency}</small>}
                <button
                  type="submit"
                  className={css.run}
                  title={t('runNodeAction')}
                  data-testid="node-run-button"
                  disabled={!canRun}
                >
                  {t('generate')}
                </button>
                {hasDownstream && flows?.runDownstream && <>
                  <button type="button" aria-label={t('rerunDownstream')} className={css.runOptions}
                    disabled={!canRun} popoverTarget={`run-options-${id}`}><IconChevronDownOutlineRegular size={14} /></button>
                  <div id={`run-options-${id}`} popover="auto" className={css.runMenu}>
                    <RunEstimate price={downstreamPrice} t={t} />
                    <button type="button" disabled={!canRun || !downstreamPrice.ready()} onClick={event => {
                      event.currentTarget.parentElement?.hidePopover()
                      void handleRun(true)
                    }}>{t('rerunDownstream')}</button>
                  </div>
                </>}
              </>
            )}
          </div>
        </div>
      </form>
      {promptDialogOpen && onChangeNode && (
        <Dialog
          title={t('prompt')}
          description={data.title}
          t={t}
          onClose={closePromptDialog}
          footer={
            <Button variant="primary" onClick={closePromptDialog}>
              {t('close')}
            </Button>
          }
        >
          {promptAssets && promptAssets.length > 0 && (
            <div className={css.promptDialogAssets} role="group" aria-label={t('insertAssetRef')}>
              {promptAssets.map(asset => {
                const token = names.display('@' + asset.refKey)
                return (
                  <button
                    key={asset.refKey}
                    type="button"
                    className={css.promptActionButton}
                    disabled={busy || props.disabled}
                    onClick={() => {
                      const lead = prompt.length > 0 && !/\s$/u.test(prompt) ? ' ' : ''
                      const shown = `${prompt}${lead}${token} `
                      const stored = names.encode(shown).text
                      setEdit({ id, names, before: data.prompt, stored, shown })
                      onChangeNode({ ...data, prompt: stored })
                    }}
                  >
                    {token}
                  </button>
                )
              })}
            </div>
          )}
          <TextArea
            data-modal-autofocus=""
            aria-label={t('prompt')}
            rows={8}
            disabled={busy || props.disabled}
            placeholder={t(isVideo ? 'composeVideo' : 'composeImage')}
            value={prompt}
            onChange={handleDialogPromptChange}
          />
        </Dialog>
      )}
    </section>
  )
}
