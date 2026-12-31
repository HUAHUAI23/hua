#!/usr/bin/env node
/**
 * Command-line entry for dsh.
 * @module @deepseek-ai/dsh/bin
 */

/* v8 ignore file -- built-bin acceptance exercises this self-executing dispatch. */

import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getDshRuntimeVersion, loadLayeredEnv, StartupError } from '@deepseek-ai/dsh-app-boot'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { parseDshArgs } from './args.ts'
import { bundledPnpm } from './bundled-pnpm.ts'
import { reportStartupFailure } from './startup-diagnostics.ts'
import type { RunProfileOptions } from './profile-boot.ts'

/** Installation-owned dependencies supplied by a packaged CLI launcher. */
export type RunCliOptions = Pick<RunProfileOptions, 'packageManager'> & {
  /** Permit plugin commands for Desktop's existing profile; reserved for its installed carrier. */
  manageDesktopProfile?: boolean
}

/**
 * Run the public dsh command-line interface.
 * @param options - Package runtime and Desktop profile access supplied by the installation.
 * @returns a promise that settles when the selected command mode finishes.
 */
export async function runCli(options: RunCliOptions = {}): Promise<void> {
  const version = getDshRuntimeVersion()
  const { manageDesktopProfile, packageManager = bundledPnpm() } = options
  const invocation = parseDshArgs(process.argv.slice(2), version, manageDesktopProfile)

  if (invocation.mode !== 'exit' && invocation.profile === 'hua-web') {
    process.env.HUA_HOME ||= join(homedir(), '.hua-web')
    process.env.DSH_HOME ||= join(process.env.HUA_HOME, 'dsh')
    mkdirSync(process.env.HUA_HOME, { mode: 0o700, recursive: true })
    if (invocation.mode === 'profile' && invocation.args[0] === '--reset-password') {
      const { resetPassword } = await import('@hua/hua-web/reset')
      process.exitCode = await resetPassword(process.env.HUA_HOME, invocation.args.slice(1))
      return
    }
  }

  switch (invocation.mode) {
    case 'exit':
      process.exitCode = invocation.exitCode
      return
    case 'profile': {
      let patchFiles = invocation.patches
      if (invocation.profile === 'hua-web' || invocation.profile === 'hua') {
        const { prepareHuaWeb } = await import('@hua/hua-web/prepare')
        const failure = await prepareHuaWeb()
        if (failure !== undefined) {
          console.error(failure)
          process.exitCode = 1
          return
        }
      }
      if (invocation.profile === 'hua-run') {
        // Claims the Hua data directory and enters the workspace before any configuration is read.
        const { prepareHuaRun } = await import('@hua/cli-run/prepare')
        const prepared = await prepareHuaRun(invocation.args, invocation.patches)
        if ('exitCode' in prepared) {
          process.exitCode = prepared.exitCode
          return
        }
        patchFiles = [...prepared.patches]
      }
      const { runProfile } = await import('./profile-boot.ts')
      try {
        await runProfile({
          environment: loadLayeredEnv('dsh'),
          profile: invocation.profile,
          fromDefaultProfile: invocation.fromDefaultProfile,
          patchFiles,
          args: invocation.args,
          packageManager,
        })
      } catch (error) {
        if (!(error instanceof StartupError)) throw error
        await reportStartupFailure(error, { home: resolveDshHome(), version, profile: invocation.profile })
        process.exit(1)
      }
      break
    }
    case 'plugin': {
      const { runPlugin } = await import('./plugin.ts')
      process.exitCode = await runPlugin(invocation.profile, invocation.args, packageManager)
      break
    }
    case 'dump-config': {
      const { runDumpConfig } = await import('./dump-config.ts')
      runDumpConfig(
        invocation.profile,
        invocation.defaultOnly,
        invocation.patches,
        invocation.fromDefaultProfile,
      )
      break
    }
    case 'dump-config-schema': {
      const { runDumpConfigSchema } = await import('./dump-config-schema.ts')
      await runDumpConfigSchema(invocation.profile, invocation.patches, invocation.fromDefaultProfile)
      break
    }
    default:
      invocation satisfies never
      throw new Error(`dsh: unhandled invocation mode ${JSON.stringify(invocation)}`)
  }
}

if (import.meta.main) {
  await runCli()
}
