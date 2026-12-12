/**
 * The node forms that are open right now, by target. A form holds the
 * person's latest typing for up to its 200ms commit debounce, so the
 * assistant reads an open form before the canvas store, and writes
 * accepted changes into it as well as into the canvas. A target with no
 * open form is read from the canvas, which is then the latest truth.
 */
import type { NodeFormChange } from '@mina/contracts/modules/canvas/node-form-revise'

import type { NodeTaskFormValue } from '../forms/model-form-utils'

/** `draft` is the new-node composer; any other key is a node id. */
export type LiveFormKey = 'draft' | `node:${string}`

export interface LiveForm {
  values(): NodeTaskFormValue
  /** Write accepted values without re-running the form's commit listener. */
  write(value: NodeTaskFormValue): void
  /** Briefly mark the fields an accepted proposal changed. */
  flash(changes: readonly NodeFormChange[]): void
  /** Subscribe to value changes, for surfaces that show a live snapshot. */
  subscribe(listener: () => void): () => void
}

const forms = new Map<LiveFormKey, LiveForm>()
const listeners = new Set<() => void>()
let version = 0

const notify = () => {
  version += 1
  for (const listener of listeners) listener()
}

export const liveFormKey = (target: { kind: 'draft' } | { kind: 'node'; nodeId: string }): LiveFormKey =>
  target.kind === 'draft' ? 'draft' : `node:${target.nodeId}`

/** Register an open form; the returned function unregisters exactly this one. */
export const registerLiveForm = (key: LiveFormKey, form: LiveForm): (() => void) => {
  forms.set(key, form)
  notify()
  return () => {
    if (forms.get(key) !== form) return
    forms.delete(key)
    notify()
  }
}

export const liveForm = (key: LiveFormKey): LiveForm | undefined => forms.get(key)

/** Changes whenever a form opens or closes. */
export const subscribeLiveForms = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const liveFormsVersion = (): number => version
