/** Fail Desktop startup when the Hua profile's product bundle was skipped. */

const HUA_BUNDLE = '@hua/hua-base'

/** Stable Host-to-Desktop classification for an unavailable Hua profile bundle. */
export class HuaProfileStartupError extends Error {
  readonly failureKind = 'hua-profile' as const
}

/** A loaded profile and the bundles that could not contribute to it. */
export interface DesktopLoadedProfile {
  readonly name: string
  readonly skippedBundles: readonly { readonly packageName: string; readonly reason: string }[]
}

/** Stop the Desktop Host before an incomplete Hua profile can run as baseline DSH. */
export function assertHuaProfileReady(profile: DesktopLoadedProfile): void {
  if (profile.name !== 'hua') return
  const skipped = profile.skippedBundles.find(bundle => bundle.packageName === HUA_BUNDLE)
  if (skipped !== undefined) {
    throw new HuaProfileStartupError(`Hua could not load its application bundle ${HUA_BUNDLE}: ${skipped.reason}. `
      + 'Restart Hua. If it remains unavailable, reinstall the latest Hua package. Your local projects are stored separately.')
  }
}
