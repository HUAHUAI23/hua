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
 * @returns The product name. General settings display the installed version.
 */
export function HuaBrandName() {
  return <span data-hua-brand="">hua</span>
}
