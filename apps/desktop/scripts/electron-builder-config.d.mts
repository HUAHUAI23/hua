/** Import the factory without evaluating an ordinary release configuration. */
export { createElectronBuilderConfig } from '../electron-builder.config.mjs'

/** Write the cache settings used by the Windows manifest provider. */
export function writeWindowsUpdateConfig(
  resourcesDir: string,
  cloud: import('../src/cloud-environment.ts').PackagedCloud,
  enabled: boolean,
  channel: 'stable' | 'nightly' | 'develop',
  cacheDirectory: string,
): Promise<void>
