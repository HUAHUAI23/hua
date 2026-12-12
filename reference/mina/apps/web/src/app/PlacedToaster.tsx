import { Toaster } from '@mina/ui/components/sonner'

import { useToasterPlacement } from './toaster-placement'

export function PlacedToaster() {
  const position = useToasterPlacement((state) => state.position)
  return <Toaster position={position} />
}
