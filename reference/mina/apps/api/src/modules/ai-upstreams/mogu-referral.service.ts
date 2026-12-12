import {
  DEFAULT_MOGU_PORTAL_URL, MoguUserInviteSchema, SaveMoguReferralSettingsSchema, moguPortalUrl,
  type MoguReferralSettings, type MoguUserInvite, type SaveMoguReferralSettings,
} from '@mina/contracts/schemas/mogu-referral'
import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import type { MoguReferralRepository } from './mogu-referral.repository'

const userNotFound = () => new HttpError(404, 'ADMIN_USER_NOT_FOUND', { fallbackMessage: 'User not found.', messageKey: 'api_error_admin_user_not_found' })

export class MoguReferralService {
  constructor(private readonly repository: MoguReferralRepository) {}

  private async resolve(): Promise<MoguReferralSettings> {
    return await this.repository.settings() ?? { revision: 0, config: { portalUrl: DEFAULT_MOGU_PORTAL_URL, defaultInviteCode: '' } }
  }

  async portalLink(actor: AuthActor) {
    const [settings, inviterCode] = await Promise.all([this.resolve(), this.repository.directInviterCode(actor.userId)])
    return { url: moguPortalUrl(settings.config.portalUrl, inviterCode || settings.config.defaultInviteCode) }
  }

  async settings(actor: AuthActor) {
    assertAdmin(actor)
    return this.resolve()
  }

  async saveSettings(actor: AuthActor, raw: SaveMoguReferralSettings) {
    assertAdmin(actor)
    const input = SaveMoguReferralSettingsSchema.parse(raw)
    // Invitations are managed separately; a pasted URL must not silently supply a third fallback.
    input.config.portalUrl = moguPortalUrl(input.config.portalUrl, '')
    if (!await this.repository.saveSettings(input, actor.userId)) throw new HttpError(409, 'SYSTEM_SETTINGS_CONFLICT', {
      fallbackMessage: 'Configuration changed. Reload before saving again.', messageKey: 'api_error_system_settings_conflict',
    })
    return this.resolve()
  }

  async userCode(actor: AuthActor, userId: string): Promise<MoguUserInvite> {
    assertAdmin(actor)
    const inviteCode = await this.repository.userCode(userId)
    if (inviteCode === undefined) throw userNotFound()
    return { inviteCode }
  }

  async saveUserCode(actor: AuthActor, userId: string, raw: MoguUserInvite): Promise<MoguUserInvite> {
    assertAdmin(actor)
    const input = MoguUserInviteSchema.parse(raw)
    if (!await this.repository.saveUserCode(userId, input.inviteCode, actor.userId)) throw userNotFound()
    return input
  }
}
