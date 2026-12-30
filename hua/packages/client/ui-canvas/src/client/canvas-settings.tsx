/** Generation choices shared by the active canvas and its assistant. */
import { useCallback, useState, type ReactNode } from 'react'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, Dialog, Notice, Select } from '@hua/ui-kit/client'
import type { CanvasGenerationChoice as Choice, CanvasGenerationDefaults } from '@hua/canvas/types'
import type { GenerationModelOption } from '../types.ts'
import { durationOptions } from '@hua/contracts'
import { ModelControls } from './model-toolbar.tsx'
import type { GenerationNodeParams } from './model-params-form.tsx'
import { reconcileModelParams } from './model-params.ts'
import type { CanvasTranslate } from './node-registry.ts'
import css from './canvas-settings.module.css'

type Kind = GenerationModelOption['kind']

interface Preferences {
  defaults: CanvasGenerationDefaults
  realPersonMode?: boolean
  setRealPersonMode?: (enabled: boolean) => void
  error: boolean
  saving: boolean
  update: (kind: Kind, choice?: Choice) => void
}

function durationRange(model: GenerationModelOption, params?: GenerationNodeParams) {
  const options = durationOptions(model.ui, params)
  if (!options?.seconds.length) return
  const { seconds } = options
  const first = seconds[0]
  return first !== undefined && seconds.length > 1 && seconds.every((n, i) => n === first + i)
    ? `${seconds[0]}–${seconds.at(-1)}` : seconds.join(' / ')
}

/** Resolve against today's connections without applying a missing model's parameters to a different model.
 * @param kind - New node's output type.
 * @param models - Live model catalog for this connection source.
 * @param choice - Stored override, if any.
 * @returns Connected model, compatible parameters and alternatives.
 */
export function generationChoice(kind: Kind, models: readonly GenerationModelOption[] = [], choice?: Choice) {
  const available = models.filter(item => item.kind === kind && item.hasConnection !== false)
  const pinned = available.find(item => item.key === choice?.model)
  const model = choice ? pinned : available[0]
  const params = pinned && choice && Object.keys(choice.params).length ? reconcileModelParams(choice.params, pinned.ui) : undefined
  return { model, params, available, missing: !!choice && !pinned }
}

interface Props extends Partial<PropsRenderSlots<'hua.canvas.prompts'>> {
  preferences: Preferences
  models: readonly GenerationModelOption[]
  t: CanvasTranslate
  openModels?: (() => void) | undefined
  onClose: () => void
}

/** Keep the canvas mounted while editing either its new-node defaults or the shared package library.
 * @param props - Active canvas preferences, model catalog and package slot.
 * @returns Canvas settings dialog.
 */
export function CanvasSettings({ preferences, models, t, onClose, openModels, renderSlot }: Props) {
  const [page, setPage] = useState<'generationDefaults' | 'promptPackages'>('generationDefaults')
  const configure = useCallback(() => {
    onClose()
    openModels?.()
  }, [onClose, openModels])
  const renderSettings = useCallback((content: ReactNode) => <Dialog size="lg" t={t} title={t('canvasSettings')} onClose={onClose}>
    <div className={css.layout}>
      <nav aria-label={t('canvasSettings')}>
        {(['generationDefaults', 'promptPackages'] as const).map(key =>
          <button type="button" key={key} aria-current={page === key ? 'page' : undefined}
            onClick={() => { setPage(key) }}>{t(key)}</button>)}
      </nav>
      {content}
    </div>
  </Dialog>, [t, onClose, page])
  if (page === 'promptPackages') {
    const fallback = renderSettings(null)
    return renderSlot?.('hua.canvas.prompts', { renderLibrary: renderSettings }, { fallback }) ?? fallback
  }
  const canReview = models.some(model => model.kind === 'video' && model.reviewStatus === 'ready')
  const unsupported = models.some(model => model.kind === 'video' && model.hasConnection)
    && !models.some(model => model.kind === 'video' && model.hasConnection && model.reviewStatus !== 'unsupported')
  const kinds = ['image', 'video'] as const
  const missing = kinds.filter(kind => !models.some(item => item.kind === kind && item.hasConnection !== false))
  return renderSettings(
    <section className={css.defaults}>
      <p>{t('generationDefaultsHint')}</p>
      {preferences.error && <p role="alert">{t('defaultsError')}</p>}
      {missing.length > 0 && <Notice action={openModels && <Button onClick={configure}>{t('configureModels')}</Button>}>
        {missing.length === 1 && (t(missing[0] === 'image' ? 'defaultImage' : 'defaultVideo') + ' · ')}{t('noConnection')}
      </Notice>}
      {kinds.map(kind => <GenerationSection key={kind}
        kind={kind} preferences={preferences} models={models} t={t} />)}
      {preferences.setRealPersonMode && <section className={css.group}>
        <div className={css.reviewRow}>
          <h3>{t('realPersonMode')}</h3>
          <Switch label={t('realPersonMode')} checked={!!preferences.realPersonMode}
            disabled={preferences.saving || (!canReview && !preferences.realPersonMode)}
            describedBy="hua-review-hint" onChange={preferences.setRealPersonMode} />
        </div>
        <p id="hua-review-hint">{t('reviewHint')}</p>
        {!canReview && <p>{t(unsupported ? 'reviewNotSupported' : 'reviewMissing')}</p>}
        {!canReview && openModels && <div><Button onClick={configure}>{t('reviewConfigure')}</Button></div>}
      </section>}
    </section>
  )
}

function GenerationSection({ kind, preferences, models, t }: Pick<Props, 'preferences' | 'models' | 't'> & { kind: Kind }) {
  const choice = preferences.defaults[kind]
  const { model, params, available, missing } = generationChoice(kind, models, choice)
  const heading = t(kind === 'image' ? 'defaultImage' : 'defaultVideo')
  const follow = available[0] ? t('followModel') + ' · ' + available[0].displayName : t('followModel')
  const { update } = preferences
  const choose = useCallback((value: string) => {
    const selected = available.find(item => item.key === value)
    update(kind, selected ? { model: selected.key, params: selected.ui.defaults } : undefined)
  }, [available, kind, update])
  const change = useCallback((next: GenerationNodeParams) => {
    if (model) update(kind, { model: model.key, params: reconcileModelParams(next, model.ui) })
  }, [kind, model, update])
  const range = kind === 'video' && model && durationRange(model, params)
  return <section className={css.group} data-capability={kind} aria-label={heading}>
    <h3>{heading}</h3>
    <Select aria-label={heading} value={choice?.model ?? ''} disabled={preferences.saving || (!available.length && !choice)}
      options={[
        { value: '', label: follow },
        ...(missing && choice ? [{ value: choice.model, label: choice.model, disabled: true }] : []),
        ...available.map(item => ({ value: item.key, label: item.displayName })),
      ]}
      onChange={choose} />
    {missing && <p role="status">{t('missingDefault')}</p>}
    {model && <div className={css.controls}>
      <ModelControls ui={model.ui} values={params ?? {}} t={t} disabled={preferences.saving} referenceDuration
        onChange={change} />
    </div>}
    {range && <p>{t('referenceDurationRange').replace('{range}', range)}</p>}
  </section>
}
