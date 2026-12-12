import { create } from 'zustand'

type ToasterPosition = 'bottom-center' | 'top-center'

/**
 * Notifications sit at the bottom centre, except over a canvas, whose composer docks there: while a
 * canvas is open they move to the top centre, which the canvas leaves clear.
 */
export const useToasterPlacement = create<{ position: ToasterPosition }>(() => ({ position: 'bottom-center' }))

/** Moves notifications to the top for as long as the returned release has not been called. */
export const holdToastsAtTop = (): (() => void) => {
  useToasterPlacement.setState({ position: 'top-center' })
  return () => useToasterPlacement.setState({ position: 'bottom-center' })
}
