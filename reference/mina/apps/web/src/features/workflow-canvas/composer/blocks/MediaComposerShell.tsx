/** 渲染媒体节点表单外壳，并对刚应用的 AI 变更区域给出瞬时高亮。 */
import { useRef, type ReactNode, type RefObject } from 'react'
import { useStore } from '@tanstack/react-form'
import { Library, Maximize2 } from 'lucide-react'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import type { DeepKeys } from '@tanstack/react-form'
import { cn } from '@mina/ui/lib/utils'

import { useI18n, useMessages } from '../../../../app/i18n-provider'
import { RunControls } from '../../components/panels/RunControls'
import { ModelConfigToolbar, toolbarIconButtonClassName } from '../../forms/field-groups/ModelConfigToolbar'
import type { PromptFieldActions } from '../../forms/shared/PromptField'
import { useTaskCostEstimate } from '../../forms/api/use-task-cost-estimate'
import {
  deriveGenerationMode,
  deriveModelCompatibilityMode,
  paramsForSpec,
  useClientModelRegistry,
  type ClientModelSpec,
} from '../../forms/registry/client-model-registry'
import { MediaSlotList, MediaSlotTabs } from '../../components/media-slots/MediaSlotList'
import { useCanvasUiStore } from '../../store/canvas-ui-store'
import { useMediaTaskForm } from '../media-task-form'
import type { NodeTaskFormValue } from '../../forms/model-form-utils'
import { VideoInputTabs, VideoInputMedia } from './VideoInputMedia'
import { videoInputIssue } from '../../domain/video-input-policy'
import { NodeFormAssistantPopover } from '../NodeFormAssistantPopover'

interface MediaComposerShellProps {
  /** Let a bounded editor allocate its remaining height to the prompt. */
  fillHeight?: boolean | undefined
  mode: 'collapsed' | 'expanded'
  modelScope?: 'all' | 'compatible-kind' | undefined
  onExpand?: (() => void) | undefined
  promptClassName?: string | undefined
  runError?: string | undefined
  running?: boolean | undefined
  submitDisabled?: boolean | undefined
  submitLabel?: string | undefined
  /**
   * Fields only: no AI helper and no run button, for a host that has its own way to ask the
   * agent and to run the node (the agent workspace's shot dialog).
   */
  bare?: boolean | undefined
}

const configSectionClassName = 'mina-wc-config-section relative grid min-h-0 gap-2 rounded-md bg-transparent p-0'
const composerCardClassName = 'mina-wc-composer-card relative grid min-h-0 min-w-0 grid-rows-[minmax(0,auto)_minmax(0,1fr)] gap-(--composer-row-gap) overflow-hidden [--composer-media-gap:12px] [--composer-media-width:64px] [--composer-row-gap:10px]'
const composerBodyClassName = 'mina-wc-composer-body relative grid min-h-24 min-w-0 grid-cols-[144px_minmax(0,1fr)] items-start gap-(--composer-media-gap) overflow-hidden rounded-md bg-surface-container-lowest/45 p-2'
const attachmentLayerClassName = 'mina-wc-attachment-layer pointer-events-none relative z-[4] col-span-full col-start-1 row-start-1 min-w-0 w-full'
const composerPromptClassName = 'mina-wc-composer-prompt relative z-[1] col-start-2 row-start-1 min-h-24 min-w-0 rounded-md bg-transparent p-0'
const composerPromptTextareaClassName = 'box-border max-h-[min(24dvh,220px)] min-h-24 overflow-y-auto p-0'
const collapsedShellClassName = 'mina-wc-empty-composer grid min-h-11 min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 bg-transparent p-0'
const collapsedPromptInputClassName = 'h-9 max-h-9 min-h-9 min-w-0 truncate rounded-md border-0 bg-transparent px-2 py-0 text-left text-sm leading-9 text-foreground shadow-none ring-0 outline-0 placeholder:text-foreground-quaternary hover:bg-transparent focus:bg-transparent focus-visible:bg-transparent focus-visible:shadow-none focus-visible:ring-0'
const emptyErrorClassName = 'col-span-full m-0 text-xs text-destructive'
const revisionHighlightClassName = 'animate-pulse rounded-md outline outline-2 outline-primary/40 bg-primary/5'

interface ComposerModelState {
  canSubmit: boolean
  changeModel(nextSpec: ClientModelSpec): void
  compatibilityMode: ReturnType<typeof deriveModelCompatibilityMode>
  currentValue: NodeTaskFormValue
  generationMode: ReturnType<typeof deriveGenerationMode>
  paramError: string | undefined
  mediaError: string | undefined
  selectableModels: ClientModelSpec[] | undefined
  spec: ClientModelSpec | undefined
}

const setFormValues = (
  form: ReturnType<typeof useMediaTaskForm>['form'],
  value: NodeTaskFormValue,
): void => {
  form.setFieldValue('prompt' as DeepKeys<NodeTaskFormValue>, value.prompt, {
    dontRunListeners: true,
    dontUpdateMeta: true,
    dontValidate: true,
  })
  form.setFieldValue('kind' as DeepKeys<NodeTaskFormValue>, value.kind, {
    dontRunListeners: true,
    dontUpdateMeta: true,
    dontValidate: true,
  })
  form.setFieldValue('provider' as DeepKeys<NodeTaskFormValue>, value.provider, {
    dontRunListeners: true,
    dontUpdateMeta: true,
    dontValidate: true,
  })
  form.setFieldValue('model' as DeepKeys<NodeTaskFormValue>, value.model, {
    dontRunListeners: true,
    dontUpdateMeta: true,
    dontValidate: true,
  })
  form.setFieldValue('params' as DeepKeys<NodeTaskFormValue>, value.params, {
    dontRunListeners: true,
    dontUpdateMeta: true,
    dontValidate: true,
  })
  void form.validate('change')
}

function useComposerModel({
  modelScope,
  submitDisabled,
}: {
  modelScope: 'all' | 'compatible-kind'
  submitDisabled?: boolean | undefined
}): ComposerModelState {
  const m = useMessages()
  const { commitTask, form, mediaActions, mediaSlots, videoInput } = useMediaTaskForm()
  const kind = useStore(form.store, (state) => (state.values as NodeTaskFormValue).kind)
  const provider = useStore(form.store, (state) => (state.values as NodeTaskFormValue).provider)
  const model = useStore(form.store, (state) => (state.values as NodeTaskFormValue).model)
  const params = useStore(form.store, (state) => (state.values as NodeTaskFormValue).params)
  const prompt = useStore(form.store, (state) => (state.values as NodeTaskFormValue).prompt)
  const registry = useClientModelRegistry()
  const currentValue: NodeTaskFormValue = { kind, model, params, prompt, provider }
  const compatibilityMode = deriveModelCompatibilityMode(mediaSlots)
  const generationMode = deriveGenerationMode(currentValue.kind, mediaSlots)
  const compatible = registry.listModels(currentValue.kind, compatibilityMode)
  const selectableModels = modelScope === 'all' ? registry.listAll() : undefined
  const resolvedSpec = registry.resolve({
    kind: currentValue.kind,
    provider: currentValue.provider,
    model: currentValue.model,
  })
  const spec =
    resolvedSpec && (videoInput || (compatibilityMode === 'media' ? resolvedSpec.supportsMedia : resolvedSpec.supportsText))
      ? resolvedSpec
      : compatible[0]
  const paramError = useStore(form.store, (state) => {
    const paramsMeta = state.fieldMeta.params
    return paramsMeta?.errors[0] ? String(paramsMeta.errors[0]) : undefined
  })
  const inputIssue = currentValue.kind === 'video_generation' && videoInput ? videoInputIssue({
    id: 'composer', type: 'video_generation', position: { x: 0, y: 0 },
    data: { nodeType: 'video_generation', title: '', mediaSlots: videoInput.retainedSlots, config: { task: currentValue, videoInput: videoInput.binding } },
  }) : undefined
  const imageLimit = resolvedSpec?.inputImageLimit?.(params)
  const inputImageCount = mediaSlots.inputImages?.length ?? 0
  const mediaError = inputIssue === 'unsupported' ? m.workflow_canvas_video_mode_unsupported()
    : inputIssue === 'limit' ? m.workflow_canvas_video_media_limit()
    : inputIssue === 'firstFrame' ? m.workflow_canvas_video_first_frame_required()
    : imageLimit && (inputImageCount < (imageLimit.min ?? 0) || inputImageCount > imageLimit.max)
      ? imageLimit.min === imageLimit.max
        ? m.workflow_canvas_validation_exact_input_images({ count: imageLimit.max })
        : m.workflow_canvas_validation_input_image_count({ min: imageLimit.min ?? 0, max: imageLimit.max })
      : undefined
  const canSubmit = !mediaError && (Boolean(currentValue.prompt.trim()) || Boolean(resolvedSpec?.isPromptOptional?.(params)))
    && !submitDisabled && !mediaActions.uploading

  const changeModel = (nextSpec: ClientModelSpec) => {
    const nextValue: NodeTaskFormValue = {
      ...currentValue,
      kind: nextSpec.key.kind,
      model: nextSpec.key.model,
      params: paramsForSpec(currentValue.params, nextSpec),
      provider: nextSpec.key.provider,
    }
    setFormValues(form, nextValue)
    commitTask(nextValue)
  }

  return {
    canSubmit,
    changeModel,
    compatibilityMode,
    currentValue,
    generationMode,
    paramError,
    mediaError,
    selectableModels,
    spec,
  }
}

function ComposerMediaTabs({ modelSpec }: { modelSpec: ClientModelSpec }) {
  const { composerId, mediaSlots, nodeType, videoInput } = useMediaTaskForm()
  if (videoInput) return <VideoInputTabs modelSpec={modelSpec} />
  return <MediaSlotTabs composerId={composerId} mediaSlots={mediaSlots} modelSpec={modelSpec} nodeType={nodeType} variant="attachment" />
}

function ComposerMediaSection({
  modelSpec,
  onExpand,
  variant,
}: {
  modelSpec: ClientModelSpec | undefined
  onExpand?: (() => void) | undefined
  variant: 'attachment' | 'collapsed'
}) {
  const { composerId, mediaActions, mediaSlots, nodeType, revisionHighlight, videoInput } = useMediaTaskForm()
  if (videoInput && modelSpec) return <VideoInputMedia modelSpec={modelSpec} variant={variant} onExpand={onExpand} />
  const highlighted = revisionHighlight?.fields.includes('media') ?? false
  return (
    <div className={cn(highlighted && revisionHighlightClassName)} data-node-form-field="media">
      <MediaSlotList
        composerId={composerId}
        mediaSlots={mediaSlots}
        modelSpec={modelSpec}
        nodeType={nodeType}
        onAddAssets={mediaActions.onAddAssets}
        showTabs={variant !== 'attachment'}
        variant={variant}
        {...(mediaActions.uploading !== undefined ? { uploading: mediaActions.uploading } : {})}
        onAddUpload={(slot, file, options) => {
          onExpand?.()
          mediaActions.onAddUpload(slot, file, options)
        }}
        onChange={mediaActions.onChange}
        onRemove={mediaActions.onRemove}
        onReplaceUpload={mediaActions.onReplaceUpload}
        onReorder={mediaActions.onReorder}
      />
    </div>
  )
}

/** The prompt's full editor and reference insertion live in the toolbar, beside the AI assistant. */
function ComposerPromptActions({ actionsRef }: { actionsRef: RefObject<PromptFieldActions | null> }) {
  const m = useMessages()
  return <>
    <HoverTooltip label={m.workflow_canvas_prompt_expand()} side="top" sideOffset={10}>
      <button aria-label={m.workflow_canvas_prompt_expand()} className={toolbarIconButtonClassName} onClick={() => actionsRef.current?.openEditor()} type="button">
        <Maximize2 aria-hidden className="size-4" />
      </button>
    </HoverTooltip>
    <HoverTooltip label={m.assets_reference_insert()} side="top" sideOffset={10}>
      <button aria-label={m.assets_reference_insert()} className={toolbarIconButtonClassName} onClick={() => actionsRef.current?.insertReference()} type="button">
        <Library aria-hidden className="size-4" />
      </button>
    </HoverTooltip>
  </>
}

function ComposerPromptSection({
  actionsRef,
  currentValue,
  fillHeight = false,
  mode,
  nodeType,
  onExpand,
  promptClassName,
}: {
  actionsRef?: RefObject<PromptFieldActions | null> | undefined
  currentValue: NodeTaskFormValue
  fillHeight?: boolean | undefined
  mode: 'collapsed' | 'expanded'
  nodeType: ReturnType<typeof useMediaTaskForm>['nodeType']
  onExpand?: (() => void) | undefined
  promptClassName?: string | undefined
}) {
  const m = useMessages()
  const { form, revisionHighlight } = useMediaTaskForm()
  const highlighted = revisionHighlight?.fields.includes('prompt') ?? false
  if (mode === 'collapsed') {
    return (
      <form.AppField name="prompt">
        {(field) => (
          <div
            className={cn(highlighted && revisionHighlightClassName)}
            data-node-form-field="prompt"
            onFocusCapture={onExpand}
            onPointerDown={onExpand}
          >
            <field.TextField
              ariaLabel={m.workflow_canvas_prompt()}
              inputClassName={collapsedPromptInputClassName}
              placeholder={currentValue.kind === 'video_generation' ? m.workflow_canvas_prompt_placeholder_video() : m.workflow_canvas_prompt_placeholder_image()}
            />
          </div>
        )}
      </form.AppField>
    )
  }

  return (
    <section
      className={cn('mina-wc-prompt-section relative min-w-0', fillHeight && 'h-full min-h-0', highlighted && revisionHighlightClassName)}
      aria-label={m.workflow_canvas_prompt()}
      data-node-form-field="prompt"
    >
      <form.AppField name="prompt">
        {(field) => (
          <field.TextField
            actionsRef={actionsRef}
            fillHeight={fillHeight}
            multiline
            placeholder={nodeType === 'video_generation' ? m.workflow_canvas_prompt_placeholder_video() : m.workflow_canvas_prompt_placeholder_image()}
            textareaClassName={cn(composerPromptTextareaClassName, promptClassName)}
          />
        )}
      </form.AppField>
    </section>
  )
}

function ComposerConfigSection({
  modelState,
  promptActions,
  runError,
  running,
  submitLabel,
  bare = false,
}: {
  modelState: ComposerModelState & { spec: ClientModelSpec }
  promptActions?: ReactNode
  runError?: string | undefined
  running?: boolean | undefined
  submitLabel: string
  bare?: boolean | undefined
}) {
  const m = useMessages()
  const { composerId, continuations, form, mediaSlots, revisionHighlight } = useMediaTaskForm()
  const { locale } = useI18n()
  const highlighted = revisionHighlight?.fields.some((field) => field === 'model' || field === 'param') ?? false
  const taskCost = useTaskCostEstimate(modelState.currentValue, mediaSlots)
  const advancedOpen = useCanvasUiStore((state) => state.advancedOpenByComposerId[composerId] ?? false)
  const setComposerAdvancedOpen = useCanvasUiStore((state) => state.setComposerAdvancedOpen)

  return (
    <section
      className={cn(configSectionClassName, highlighted && revisionHighlightClassName)}
      aria-label={m.workflow_canvas_model_configuration()}
      data-node-form-field="configuration"
    >
      <ModelConfigToolbar
        assistantControl={bare ? promptActions : <>{promptActions}<NodeFormAssistantPopover /></>}
        hideRun={bare}
        advancedOpen={advancedOpen}
        canSubmit={modelState.canSubmit}
        compatibilityMode={modelState.compatibilityMode}
        form={form}
        generationMode={modelState.generationMode}
        models={modelState.selectableModels}
        onModelChange={modelState.changeModel}
        onRun={() => {
          void form.handleSubmit()
        }}
        runAlternatives={continuations ? [{ label: m.workflow_canvas_run_with_continuations({ nodes: new Intl.ListFormat(locale).format(continuations.titles) }), onRun: continuations.run }] : undefined}
        runError={runError}
        running={running}
        setAdvancedOpen={(open) => setComposerAdvancedOpen(composerId, open)}
        spec={modelState.spec}
        submitLabel={submitLabel}
        taskCost={taskCost}
      />

      {modelState.mediaError ? <p className="mt-1 text-xs text-destructive" role="alert">{modelState.mediaError}</p> : null}
      {modelState.paramError ? <em className="mt-1 block text-xs font-medium not-italic text-destructive">{modelState.paramError}</em> : null}
    </section>
  )
}

export function MediaComposerShell({
  bare = false,
  fillHeight = false,
  mode,
  modelScope = 'compatible-kind',
  onExpand,
  promptClassName,
  runError,
  running,
  submitDisabled,
  submitLabel,
}: MediaComposerShellProps) {
  const m = useMessages()
  const { form, mediaActions, mediaSlots, nodeType, videoInput } = useMediaTaskForm()
  const modelState = useComposerModel({ modelScope, submitDisabled })
  const promptActionsRef = useRef<PromptFieldActions | null>(null)
  const { canSubmit, currentValue, generationMode, spec } = modelState
  const resolvedSubmitLabel = submitLabel ?? m.workflow_canvas_run()

  if (!spec) {
    return (
      <div className="p-2.5 text-xs font-medium text-foreground-quaternary">
        {m.workflow_canvas_no_models_available({ kind: currentValue.kind, mode: generationMode })}
      </div>
    )
  }

  if (mode === 'collapsed') {
    return (
      <section aria-label={m.workflow_canvas_draft_composer()} className={collapsedShellClassName}>
        <div className="relative min-w-0" onPointerDown={onExpand}>
          <ComposerMediaSection modelSpec={spec} onExpand={onExpand} variant="collapsed" />
        </div>
        <ComposerPromptSection currentValue={currentValue} mode="collapsed" nodeType={nodeType} onExpand={onExpand} />
        <RunControls
          compact
          disabled={!canSubmit || Boolean(running)}
          label={mediaActions.uploading ? m.workflow_canvas_uploading() : m.workflow_canvas_run()}
          onRun={() => {
            void form.handleSubmit()
          }}
          running={running}
        />
        {runError ? <p className={emptyErrorClassName}>{runError}</p> : null}
      </section>
    )
  }

  return (
    <section aria-label={m.workflow_canvas_node_composer()} className={cn(composerCardClassName, fillHeight && 'flex-1 grid-rows-[minmax(0,1fr)_auto]')}>
      <div className="flex min-h-0 flex-col gap-2">
        <ComposerMediaTabs modelSpec={spec} />
        <div className={cn(composerBodyClassName, fillHeight && 'min-h-0 flex-1 items-stretch')}
          style={videoInput?.binding.mode === 'frames' ? { gridTemplateColumns: `${(mediaSlots.firstFrame?.length ? 64 : 136) + (spec.mediaCapabilities.lastFrame ? (mediaSlots.lastFrame?.length ? 64 : 136) + 12 : 0)}px minmax(0,1fr)` } : undefined}>
          <div className={attachmentLayerClassName}>
            <ComposerMediaSection modelSpec={spec} variant="attachment" />
          </div>
          <div className={cn(composerPromptClassName, fillHeight && 'min-h-0')}>
            <ComposerPromptSection actionsRef={promptActionsRef} currentValue={currentValue} fillHeight={fillHeight} mode="expanded" nodeType={nodeType} promptClassName={promptClassName} />
          </div>
        </div>
      </div>

      <ComposerConfigSection modelState={{ ...modelState, spec }} promptActions={<ComposerPromptActions actionsRef={promptActionsRef} />}
        runError={runError} running={running} submitLabel={resolvedSubmitLabel} bare={bare} />
    </section>
  )
}
