/** Pure market rules: prices, commission, ranking scores, cursors and content hashing. */
import { createHash } from 'node:crypto'

import type { MarketCoverage, MarketDraft, MarketKind, MarketPolicy, MarketTrialScope } from '@mina/contracts/modules/market'
import { MARKET_LIMITS } from '@mina/contracts/modules/market'

const round2 = (value: number): number => Math.round(value * 100) / 100

/** A listed price must sit inside the range; the steps are presets, a price between them is custom. */
export const isAllowedPrice = (policy: Pick<MarketPolicy, 'priceMin' | 'priceMax'>, price: number): boolean =>
  Number.isInteger(price) && price >= policy.priceMin && price <= policy.priceMax

/** Commission is rounded to cents of a credit; the seller gets the rest, so the two always add up. */
export const splitPrice = (price: number, commissionBps: number): { commission: number; seller: number } => {
  const commission = round2(price * commissionBps / 10_000)
  return { commission, seller: round2(price - commission) }
}

/** A Bayesian average pulls listings with few ratings towards the platform's prior. */
export const ratingScore = (sum: number, count: number, prior = { mean: 4, weight: 5 }): number =>
  count === 0 ? 0 : Math.round(((sum + prior.mean * prior.weight) / (count + prior.weight)) * 10_000) / 10_000

export const ratingAverage = (sum: number, count: number): number => count === 0 ? 0 : Math.round((sum / count) * 10) / 10

/** `P` + UTC `yyyyMMddHHmmss` + 6 random digits: the number a buyer reads to support. */
export const newMarketOrderNo = (now: number): string => {
  const stamp = new Date(now).toISOString().replace(/\D/g, '').slice(0, 14)
  return `P${stamp}${Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => String(byte % 10)).join('')}`
}

export const marketId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

/** Stable JSON: object keys sorted, so equal content always hashes equal. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** The content row's id: the same prompts submitted twice share one row. */
export const contentId = (kind: MarketKind, locale: string, content: unknown): string =>
  `mcnt_${createHash('sha256').update(`${kind}\u0000${locale}\u0000${canonical(content)}`).digest('hex')}`

export const contentByteSize = (content: unknown): number => Buffer.byteLength(JSON.stringify(content))

/** The trial a seller gets without choosing: the first two stages, or the plain writing chains. */
export const recommendedTrialScope = (kind: MarketKind, coverage: MarketCoverage): MarketTrialScope =>
  kind === 'script'
    ? { stages: (coverage.stages ?? []).slice(0, 2).map(stage => stage.stage) }
    : { chains: TRIAL_CHAINS.filter(chain => !coverage.chains || coverage.chains.includes(chain)).slice(0, 2) as MarketTrialScope['chains'] }

/**
 * Studio chains a trial may run. A trial is a conversation with no canvas behind it, so chains that
 * need a project scope, a node form or a canvas to write back to (assets, style, production) stay out.
 */
export const TRIAL_CHAINS = ['conversation.general', 'writing.screenplay', 'writing.storyboard'] as const

/** A stored trial scope as it runs today: studio chains outside {@link TRIAL_CHAINS} are dropped. */
export const runnableTrialScope = (scope: MarketTrialScope): MarketTrialScope =>
  scope.chains ? { ...scope, chains: scope.chains.filter(chain => (TRIAL_CHAINS as readonly string[]).includes(chain)) } : scope

/** Which field of a draft stops it from being submitted, if any. */
export const missingDraftField = (draft: MarketDraft): string | undefined => {
  if (!draft.sourcePackageId) return 'sourcePackageId'
  if (!draft.title?.trim()) return 'title'
  if (!draft.summary?.trim()) return 'summary'
  if (!draft.cover) return 'cover'
  if (draft.price === undefined) return 'price'
  if (!draft.visibility) return 'visibility'
  if ((draft.tagIds?.length ?? 0) > MARKET_LIMITS.tags) return 'tagIds'
  return undefined
}

export interface KeysetCursor { value: string | number | null; id: string }

export const encodeCursor = (cursor: KeysetCursor): string => Buffer.from(JSON.stringify([cursor.value, cursor.id])).toString('base64url')

export const decodeCursor = (raw: string | undefined): KeysetCursor | undefined => {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown
    if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[1] !== 'string') return undefined
    const value = parsed[0]
    if (value !== null && typeof value !== 'string' && typeof value !== 'number') return undefined
    return { value, id: parsed[1] }
  } catch {
    return undefined
  }
}

/** UTC calendar day of an instant, the key of the daily statistics. */
export const utcDay = (date: Date): string => date.toISOString().slice(0, 10)
