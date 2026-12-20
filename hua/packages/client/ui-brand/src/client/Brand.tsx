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
  return <img aria-hidden="true" width={size} height={size} src="./favicon.svg" alt="" />
}

/**
 * Render the Hua wordmark in the sidebar's product-name slot.
 * @returns Product name with the installed version when available.
 */
export function HuaBrandName() {
  const desktop = (globalThis as { dshDesktop?: { productVersion?: string } }).dshDesktop
  const version = desktop?.productVersion ?? process.env.DSH_CLIENT_VERSION
  return (
    <span data-hua-brand="" style={{ display: 'flex', alignItems: 'baseline', minWidth: 0 }}>
      Hua{version && (
        <small data-hua-version="" title={version} style={{
          fontSize: 11, fontWeight: 400, letterSpacing: 0, marginLeft: 6,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>{version}</small>
      )}
    </span>
  )
}
