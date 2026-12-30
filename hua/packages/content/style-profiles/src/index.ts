/** Style profile Host service, migration and in-memory fake. */
import type { Context } from '@deepseek-ai/cordis'
import '@hua/db'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { StyleProfile, StyleProfileInput, StyleProfileScope, StyleProfiles } from './contract.ts'
import { STYLE_PROFILE_MIGRATIONS } from './migrations.ts'
import { createStyleProfilesService } from './service.ts'

export * from './contract.ts'
export { createFakeStyleProfiles } from './fake.ts'
export { STYLE_PROFILE_MIGRATIONS } from './migrations.ts'
export { createStyleProfilesService } from './service.ts'

/** Migration and service plugin name. */
export const name = 'hua-style-profiles'
/** This plugin requires the local database. */
export const inject = ['huaDb']

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Image prompts changed after a committed style save.
     * @mode emit
     * @param scope - Canvas or project owning the profile.
     */
    'hua/style-profiles/image-changed'(scope: StyleProfileScope): void
  }
  interface Context {
    /** Scoped style profile persistence. */
    styleProfiles: StyleProfiles
  }
}

/** Register the migration, backup table and Host service. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('style_profiles', STYLE_PROFILE_MIGRATIONS), 'style profile migrations')
  ctx.effect(() => ctx.huaDb.registerBackupTable({ table: 'style_profiles', entityType: 'style_profile' }), 'style profiles')
  new StyleProfilesController(ctx, createStyleProfilesService(ctx.huaDb, scope => {
    try {
      ctx.emit('hua/style-profiles/image-changed', scope)
    } catch (error) {
      ctx.logger.error(error)
    }
  }))
}

/** Remote facade exposing the Host service to a client. */
export class StyleProfilesController extends TypertRemoteService implements StyleProfiles {
  constructor(ctx: Context, private readonly service: StyleProfiles) {
    super(ctx, 'styleProfiles')
  }

  @Remote
  read(scope: StyleProfileScope): StyleProfile | undefined {
    return this.service.read(scope)
  }

  @Remote
  save(scope: StyleProfileScope, input: StyleProfileInput, expectedRev: number | null): StyleProfile {
    return this.service.save(scope, input, expectedRev)
  }
}
