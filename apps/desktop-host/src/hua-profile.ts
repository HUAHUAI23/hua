/** Fail Desktop startup when the Hua profile's product bundle was skipped. */

const HUA_BUNDLE = '@hua/hua-base'

/** Stable Host-to-Desktop classification for an unavailable Hua profile bundle. */
export class HuaProfileStartupError extends Error {
  readonly failureKind = 'hua-profile' as const

  /**
   * @param bundleName - Unavailable built-in Hua profile bundle.
   * @param reason - Resolver diagnostic retained for the crash report.
   */
  constructor(bundleName: string, reason: string) {
    super(`HUA_PROFILE_BUNDLE_UNAVAILABLE: ${bundleName}: ${reason}`)
  }
}

/** A loaded profile and the bundles that could not contribute to it. */
export interface DesktopLoadedProfile {
  readonly name: string
  readonly dir?: string
  readonly layers?: readonly { readonly packageName: string; readonly packageDir: string }[]
  readonly skippedBundles: readonly { readonly packageName: string; readonly reason: string }[]
}

/**
 * Format loaded profile, resolved bundle locations, and skipped bundle diagnostics for Host stderr logs.
 * @param profile - Loaded Desktop profile.
 * @param installAnchor - Installation package manifest used as the primary bundle anchor.
 * @returns Multi-line diagnostic summary ending with a trailing newline.
 */
export function formatProfileStartupDiagnostic(profile: DesktopLoadedProfile, installAnchor: string): string {
  const layers = (profile.layers ?? []).map(layer => `${layer.packageName}=>${layer.packageDir}`).join(', ')
  return [
    `dsh desktop host: profile=${profile.name} dir=${profile.dir ?? '(unknown)'} installAnchor=${installAnchor}`,
    `dsh desktop host: resolvedBundles=[${layers}]`,
    `dsh desktop host: skippedBundles=${JSON.stringify(profile.skippedBundles)}`,
  ].join('\n') + '\n'
}

/** Stop the Desktop Host before an incomplete Hua profile can run as baseline DSH. */
export function assertHuaProfileReady(profile: DesktopLoadedProfile): void {
  if (profile.name !== 'hua') return
  const skipped = profile.skippedBundles.find(bundle => bundle.packageName === HUA_BUNDLE)
  if (skipped !== undefined) {
    throw new HuaProfileStartupError(HUA_BUNDLE, skipped.reason)
  }
}
