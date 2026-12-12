import { AesGcmSecretBox } from '../../../lib/crypto/secret-box'
import type { CredentialHttpTransport } from '../../../modules/ai-credentials/credential-http-transport'
import { ChannelHealth } from '../../../modules/ai-routing/channel-health'
import { PlatformChannelDirectory, type PlatformChannel } from '../../../modules/ai-routing/platform-channel-directory'
import { PlatformChannelsService } from '../../../modules/ai-routing/platform-channels.service'
import { InMemoryRouteTelemetry } from '../../../modules/ai-routing/route-telemetry'
import type { SystemSettingsService } from '../../../modules/system-settings/system-settings.service'
import { FakePlatformChannelsRepository } from './fake-platform-channels.repository'

export const testSecretBox = () => new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(17)]]) })

/** The administration channel service over in-memory storage, as the test app and route tests use it. */
export const platformChannelsFixture = (settings: SystemSettingsService, options: {
  environment?: PlatformChannel[]
  transport?: CredentialHttpTransport
} = {}) => {
  const repository = new FakePlatformChannelsRepository()
  const secretBox = testSecretBox()
  const directory = new PlatformChannelDirectory(repository, secretBox, () => options.environment ?? [])
  const health = new ChannelHealth()
  const telemetry = new InMemoryRouteTelemetry()
  const transport = options.transport ?? { async request() { throw new Error('No network in tests.') } }
  const service = new PlatformChannelsService(repository, directory, settings, secretBox, transport, health, telemetry)
  return { repository, secretBox, directory, health, telemetry, service }
}
