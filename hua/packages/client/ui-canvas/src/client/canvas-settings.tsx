/** Local preferences for the models and parameters used to create nodes on one canvas. */
import { useCallback, useState, type ReactNode } from 'react'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button, Dialog, Notice, Select } from '@hua/ui-kit/client'
import type { CanvasId } from '@hua/ids'
import type { GenerationModelOption } from '../types.ts'
import { ModelControls } from './model-toolbar.tsx'
import type { GenerationNodeParams } from './model-params-form.tsx'
import { reconcileModelParams } from './model-params.ts'
import type { CanvasTranslate } from './node-registry.ts'
import css from './canvas-settings.module.css'

type Kind = GenerationModelOption['kind']
type Choice = { model: string; params: GenerationNodeParams }
type Defaults = Partial<Record<Kind, Choice>>

function isChoice(value: unknown): value is Choice {
  return typeof value === 'object' && value !== null && 'model' in value && typeof value.model === 'string'
    && 'params' in value && typeof value.params === 'object' && value.params !== null && !Array.isArray(value.params)
    && Object.values(value.params).every(item => typeof item === 'string' || typeof item === 'boolean' || Number.isFinite(item))
}

function read(key: string): Defaults {
  const raw = localStorage.getItem(key)
  if (!raw) return {}
  const stored: unknown = JSON.parse(raw)
  if (typeof stored !== 'object' || !stored) throw new Error('Invalid canvas defaults')
  const defaults: Defaults = {}
  for (const kind of ['image', 'video'] as const) {
    const choice: unknown = Reflect.get(stored, kind)
    if (choice === undefined) continue
    if (!isChoice(choice)) throw new Error('Invalid generation defaults')
    defaults[kind] = choice
  }
  return defaults
}

function load(key: string) {
  try {
    return { key, defaults: read(key), error: false }
  } catch {
    return { key, defaults: {} as Defaults, error: true }
  }
}

/** Persist only explicit choices. Failed writes keep the last saved selection.
 * @param canvasId - Owner of the preferences in this desktop profile.
 * @returns Saved choices and the per-kind update action.
 */
export function useCanvasDefaults(canvasId: CanvasId) {
  const key = 'hua.canvas.generation.' + canvasId
  const [state, setState] = useState(() => load(key))
  if (state.key !== key) setState(load(key))
  const update = useCallback((kind: Kind, choice?: Choice) => {
    const defaults = { ...state.defaults, [kind]: choice }
    try {
      localStorage.setItem(key, JSON.stringify(defaults))
      setState({ key, defaults, error: false })
    } catch {
      setState({ ...state, error: true })
    }
  }, [key, state])
  return { ...state, update }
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
  const model = pinned ?? available[0]
  const params = pinned && choice && Object.keys(choice.params).length ? reconcileModelParams(choice.params, pinned.ui) : undefined
  return { model, params, available, missing: !!choice && !pinned }
}

interface Props extends Partial<PropsRenderSlots<'hua.canvas.prompts'>> {
  preferences: ReturnType<typeof useCanvasDefaults>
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
    update(kind, value ? { model: value, params: {} } : undefined)
  }, [kind, update])
  const change = useCallback((next: GenerationNodeParams) => {
    if (model) update(kind, { model: model.key, params: next })
  }, [kind, model, update])
  return <section className={css.group} data-capability={kind} aria-label={heading}>
    <h3>{heading}</h3>
    <Select aria-label={heading} value={choice?.model ?? ''} disabled={!available.length && !choice}
      options={[
        { value: '', label: follow },
        ...(missing && choice ? [{ value: choice.model, label: choice.model, disabled: true }] : []),
        ...available.map(item => ({ value: item.key, label: item.displayName })),
      ]}
      onChange={choose} />
    {missing && <p role="status">{t('missingDefault')}</p>}
    {model && <div className={css.controls}>
      <ModelControls ui={model.ui} values={params ?? {}} t={t}
        onChange={change} />
    </div>}
  </section>
}
