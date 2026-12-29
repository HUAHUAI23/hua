/** Composition lifetime for local keyboard handlers, including a late closing keydown. */

/**
 * Guard active composition and a late closing key on the same control until keyup.
 * @param document - document whose input events belong to the caller.
 * @returns an event guard and a disposer for all listeners.
 */
export function observeComposition(document: Document): {
  guards(event: KeyboardEvent): boolean
  dispose(): void
} {
  let composing = false
  // Firefox can end composition without a keyup before focus returns to another control.
  let endedAt: EventTarget | null = null
  const start = (): void => { composing = true }
  const end = (event: Event): void => { composing = false; endedAt = event.target }
  const release = (): void => { endedAt = null }
  const blur = (): void => { composing = false; endedAt = null }
  document.addEventListener('compositionstart', start, true)
  document.addEventListener('compositionend', end, true)
  document.addEventListener('keyup', release, true)
  document.defaultView?.addEventListener('blur', blur)
  return {
    guards: (event) => {
      // oxlint-disable-next-line typescript/no-deprecated -- IME 229 covers engines without isComposing.
      const guarded = composing || (endedAt !== null && endedAt === event.target) || event.isComposing || event.keyCode === 229
      endedAt = null
      return guarded
    },
    dispose: () => {
      document.removeEventListener('compositionstart', start, true)
      document.removeEventListener('compositionend', end, true)
      document.removeEventListener('keyup', release, true)
      document.defaultView?.removeEventListener('blur', blur)
    },
  }
}
