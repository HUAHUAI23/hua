import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { HeroBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-conversation/client'

/** Props supplied by the sidebar or empty-conversation brand slot. */
type HuaBrandMarkProps = SidebarBrandMarkOwnerProps | HeroBrandMarkOwnerProps

/**
 * Render the Hua flower mark in the size requested by its owning client slot.
 * @param props - Slot-owned mark dimensions.
 * @returns Decorative Hua brand artwork.
 */
export function HuaBrandMark({ size }: HuaBrandMarkProps) {
  return <img data-hua-mark="" aria-hidden="true" width={size} height={size} src="./favicon.svg" alt="" />
}

/**
 * Render the Hua wordmark in the sidebar's product-name slot.
 * @returns Product name with the installed version when available.
 */
export function HuaBrandName() {
  const desktop = (globalThis as { dshDesktop?: { productVersion?: string } }).dshDesktop
  const version = desktop?.productVersion ?? process.env.DSH_CLIENT_VERSION
  return (
    <span data-hua-brand="">
      hua{version && (
        <small data-hua-version="" title={version}>{version}</small>
      )}
    </span>
  )
}
