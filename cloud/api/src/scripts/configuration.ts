/** File and standard input handling for the server-only configuration command. */
import { readFile } from 'node:fs/promises'
import { text } from 'node:stream/consumers'
import { S3Client } from 'bun'
import { z } from 'zod'
import { ChannelKeyring } from '../../../gateway/src/channels/keyring.ts'
import { CatalogReleases } from '../catalog/releases.ts'
import { within } from '../catalog/storage.ts'
import { secretKeys, toSecretKeys } from '../config.ts'
import type { CloudDatabase } from '../db/client.ts'
import { OpsError } from '../ops/commands.ts'
import { configuration, configure, currentConfiguration } from '../ops/configuration.ts'

const catalog = z.strictObject({
  public_url: z.httpUrl(), kid: z.string().min(1), private_key: z.base64(),
  storage: z.strictObject({
    endpoint: z.url().refine(value => value.startsWith('https://')
      || process.env.HUA_CLOUD_ENV === 'development' && value.startsWith('http://')),
    region: z.string().min(1), bucket: z.string().min(1), virtualHostedStyle: z.boolean().default(false),
    accessKeyId: z.string().min(1), secretAccessKey: z.string().min(1),
  }),
})

class InputError extends Error {}

async function json(path: string | undefined, label: string): Promise<unknown> {
  try {
    if (path) return JSON.parse(path === '-' ? await text(process.stdin) : await readFile(path, 'utf8'))
  } catch {
    // File and parser errors can include secret material.
    throw new InputError('Cannot read JSON for ' + label)
  }
  throw new InputError('Missing ' + label)
}

async function publisher(db: CloudDatabase, bytes: Buffer, apply: boolean) {
  const raw = await json(process.env.HUA_CLOUD_CATALOG_FILE, 'HUA_CLOUD_CATALOG_FILE')
  const parsed = catalog.safeParse(raw)
  if (!parsed.success) throw new InputError('Invalid HUA_CLOUD_CATALOG_FILE')
  const { kid, private_key, public_url, storage } = parsed.data
  const privateKey = await crypto.subtle.importKey('pkcs8', Buffer.from(private_key, 'base64'), 'Ed25519', false, ['sign'])
  const bucket = new S3Client(storage)
  return new CatalogReleases({
    db, publicBaseUrl: public_url, signingKey: async () => ({ kid, privateKey }),
    storage: {
      readStaged: async () => bytes,
      async publish(key, content) {
        if (apply) await within(10_000, bucket.write(key, content, { type: 'application/json' }))
      },
    },
  }).publish
}

async function credentials(path: string | undefined) {
  const raw = path ? await json(path, 'channel credentials') : {}
  const parsed = z.record(z.string().min(1), z.string().regex(/^\S+$/)).safeParse(raw)
  if (!parsed.success) throw new InputError('Invalid channel credentials')
  const values = new Map(Object.entries(parsed.data))
  return (ref: string) => {
    const value = values.get(ref)
    if (!value) throw new InputError('Missing channel credential for key_ref')
    const settings = secretKeys.safeParse(process.env.HUA_CLOUD_CHANNEL_KEYS)
    if (!settings.success) throw new InputError('Invalid HUA_CLOUD_CHANNEL_KEYS')
    const { active, keys } = toSecretKeys(settings.data)
    return { keys: new ChannelKeyring(active, keys), bytes: Buffer.from(value) }
  }
}

/** Print only validated public fields, fixed error messages and known operation codes. */
export async function runConfiguration(db: CloudDatabase, actor: string, args: string[]) {
  const [action, file, keys] = args
  try {
    if (action === 'show' && args.length === 1) {
      console.info(JSON.stringify(await db.transaction(currentConfiguration, { isolationLevel: 'repeatable read' }), null, 2))
      return
    }
    if ((action !== 'check' && action !== 'apply') || !file || args.length > 3 || file === '-' && keys === '-') {
      throw new InputError('Usage: config show | config <check|apply> <config.json> [keys.json|-]')
    }
    const input = configuration.safeParse(await json(file, 'configuration'))
    if (!input.success) {
      const section = input.error.issues[0]?.path[0]
      throw new InputError('Invalid configuration' + (section ? ' in ' + String(section) : ''))
    }
    const apply = action === 'apply'
    await configure(db, input.data, {
      actor, apply, credential: await credentials(keys),
      publisher: bytes => publisher(db, bytes, apply),
      report: changes => console.info(JSON.stringify({ changes }, null, 2)),
    })
    console.info(apply ? 'Applied' : 'Preflight passed')
  } catch (error) {
    console.error(error instanceof InputError ? error.message : error instanceof OpsError ? error.code : 'Configuration failed')
    process.exitCode = 1
  }
}
