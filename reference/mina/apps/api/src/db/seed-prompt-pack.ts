/** 将内置提示词包显式物化到指定账户，不假定存在 demo 账户。 */
import { asc, isNull } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import { ChainKeySchema, type ChainKey } from '@mina/contracts/modules/agent/chain'
import { minaLocales, type MinaLocale } from '@mina/i18n'

import { apiEnv } from '../config/env'
import {
  promptPackDescription,
  promptPackName,
  promptPackScopes,
  type PromptPackScope,
} from '../modules/agent/chains/prompt-pack'
import { DrizzlePromptModulesRepository } from '../modules/agent/repositories/drizzle-prompt-modules.repository'
import type { MinaDbClient } from './client'
import { normalizePostgresUrl } from './database-url'
import { accounts } from './schema'

/**
 * Materializes the compiled prompt pack as editable rows in one
 * deterministic package per account. Chains already fall back to the
 * same pack in code, so this is for accounts that should see the
 * modules as editable rows — and `--clear` puts an account back on the
 * code defaults.
 */
const seedPackageId = (accountId: string): string => `prompt_package_seed_${accountId}`

interface SeedOptions {
  accountIds: string[]
  activate: boolean
  allAccounts: boolean
  chainKeys: ChainKey[]
  clear: boolean
  dryRun: boolean
  locales: MinaLocale[]
}

const usage = `Usage: bun src/db/seed-prompt-pack.ts [options]

  --account-id=<id>   Seed this account. Repeatable.
  --all-accounts      Seed every account in the database.
  --chain=<chainKey>  Only seed this chain. Repeatable. Defaults to every chain.
  --locale=<locale>   Only seed this locale. Repeatable. Defaults to every locale.
  --no-activate       Create or update the package without making it the active one.
  --clear             Delete the seeded package so the account falls back to the code defaults.
  --dry-run           Report what would be written without touching the database.
`

const parseOptions = (argv: string[]): SeedOptions => {
  const options: SeedOptions = {
    accountIds: [],
    activate: true,
    allAccounts: false,
    chainKeys: [],
    clear: false,
    dryRun: false,
    locales: [],
  }

  for (const arg of argv) {
    const [flag, rawValue] = arg.split(/=(.*)/s)
    const value = rawValue?.trim()
    switch (flag) {
      case '--account-id':
        if (!value) {
          throw new Error('--account-id requires a value.')
        }
        options.accountIds.push(value)
        break
      case '--all-accounts':
        options.allAccounts = true
        break
      case '--chain': {
        const chainKey = ChainKeySchema.safeParse(value)
        if (!chainKey.success) {
          throw new Error(`Unknown chain key: ${value ?? ''}. Expected one of ${ChainKeySchema.options.join(', ')}.`)
        }
        options.chainKeys.push(chainKey.data)
        break
      }
      case '--locale': {
        const locale = minaLocales.find((candidate) => candidate === value)
        if (!locale) {
          throw new Error(`Unknown locale: ${value ?? ''}. Expected one of ${minaLocales.join(', ')}.`)
        }
        options.locales.push(locale)
        break
      }
      case '--no-activate':
        options.activate = false
        break
      case '--clear':
        options.clear = true
        break
      case '--dry-run':
        options.dryRun = true
        break
      case '--help':
      case '-h':
        console.log(usage)
        process.exit(0)
        break
      default:
        throw new Error(`Unknown option: ${arg}\n\n${usage}`)
    }
  }

  return options
}

const selectScopes = (options: SeedOptions): PromptPackScope[] =>
  promptPackScopes().filter((scope) =>
    (options.chainKeys.length === 0 || options.chainKeys.includes(scope.chainKey)) &&
    (options.locales.length === 0 || options.locales.includes(scope.locale)))

const resolveAccountIds = async (db: MinaDbClient, options: SeedOptions): Promise<string[]> => {
  if (options.allAccounts) {
    const rows = await db.select({ id: accounts.id })
      .from(accounts)
      .where(isNull(accounts.deletedAt))
      .orderBy(asc(accounts.id))
    return rows.map((row) => row.id)
  }
  return options.accountIds
}

const clearAccount = async (
  repository: DrizzlePromptModulesRepository,
  accountId: string,
): Promise<void> => {
  const packageId = seedPackageId(accountId)
  const deleted = await repository.deletePackage({ accountId, packageId, timestamp: new Date().toISOString() })
  console.log(`  ${accountId} -> ${packageId} (${deleted ? 'deleted, now on code defaults' : 'nothing to delete'})`)
}

const seedAccount = async (
  repository: DrizzlePromptModulesRepository,
  input: { accountId: string; activate: boolean; scopes: PromptPackScope[] },
): Promise<void> => {
  const packageId = seedPackageId(input.accountId)
  const timestamp = new Date().toISOString()
  const existing = await repository.findPackage({ accountId: input.accountId, packageId })

  if (existing) {
    await repository.updatePackage({
      accountId: input.accountId,
      description: promptPackDescription,
      name: promptPackName,
      packageId,
      timestamp,
    })
  } else {
    await repository.createPackage({
      isSystem: true,
      accountId: input.accountId,
      description: promptPackDescription,
      id: packageId,
      isActive: false,
      name: promptPackName,
      timestamp,
    })
  }

  for (const scope of input.scopes) {
    await repository.replaceModules({
      accountId: input.accountId,
      chainKey: scope.chainKey,
      items: scope.items,
      locale: scope.locale,
      packageId,
      timestamp,
    })
  }

  if (input.activate) {
    await repository.activatePackage({ accountId: input.accountId, packageId, timestamp })
  }

  const state = existing ? 'updated' : 'created'
  const activation = input.activate ? ', activated' : ''
  console.log(`  ${input.accountId} -> ${packageId} (${state}${activation})`)
}

const options = parseOptions(process.argv.slice(2))
const scopes = selectScopes(options)

if (!options.dryRun && !options.allAccounts && options.accountIds.length === 0) {
  throw new Error('Choose at least one target with --account-id=<id> or --all-accounts.')
}

if (!options.clear && scopes.length === 0) {
  throw new Error('No prompt pack scopes matched the requested chains and locales.')
}

const moduleCount = scopes.reduce((total, scope) => total + scope.items.length, 0)
console.log(options.clear
  ? `Prompt pack "${promptPackName}": clearing seeded packages.`
  : `Prompt pack "${promptPackName}": ${scopes.length} scopes, ${moduleCount} modules.`)

if (options.dryRun) {
  for (const scope of scopes) {
    console.log(`  ${scope.locale} ${scope.chainKey}: ${scope.items.map((item) => item.name).join(' | ')}`)
  }
  console.log('Dry run: no database writes.')
} else {
  const pg = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
  const db: MinaDbClient = drizzle({ client: pg })

  try {
    const repository = new DrizzlePromptModulesRepository(db)
    const accountIds = await resolveAccountIds(db, options)

    if (accountIds.length === 0) {
      throw new Error('No active accounts matched --all-accounts.')
    }

    for (const accountId of accountIds) {
      await (options.clear
        ? clearAccount(repository, accountId)
        : seedAccount(repository, { accountId, activate: options.activate, scopes }))
    }

    console.log(`${options.clear ? 'Cleared' : 'Seeded'} ${accountIds.length} account(s).`)
  } finally {
    await pg.end({ timeout: 1 })
  }
}
