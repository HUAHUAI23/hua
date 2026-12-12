import type { PlatformPackKind } from '@mina/contracts/modules/admin'

/** One stored platform default, as rows keep it. */
export interface PlatformDefaultPackRecord {
  content: Record<string, unknown>
  id: string
  kind: PlatformPackKind
  moduleCount: number
  promotedByUserId?: string
  sourceName?: string
  sourcePackageId?: string
  updatedAt: string
}

export interface PlatformPacksRepository {
  /** Every kind that currently overrides its compiled default. */
  list(): Promise<PlatformDefaultPackRecord[]>
  find(kind: PlatformPackKind): Promise<PlatformDefaultPackRecord | undefined>
  /** Lightweight identity for runtime invalidation without loading package content. */
  version(kind: PlatformPackKind): Promise<string | undefined>
  /** Replaces whatever this kind had; promotion is never incremental. */
  upsert(input: {
    content: Record<string, unknown>
    id: string
    kind: PlatformPackKind
    moduleCount: number
    promotedByUserId?: string
    sourceName?: string
    sourcePackageId?: string
    timestamp: string
  }): Promise<PlatformDefaultPackRecord>
  /** The reset: what remains is the compiled default. */
  clear(kind: PlatformPackKind, timestamp: string): Promise<boolean>
}
