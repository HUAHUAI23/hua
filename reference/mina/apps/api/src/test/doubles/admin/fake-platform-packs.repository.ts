import type { PlatformPackKind } from '@mina/contracts/modules/admin'

import type {
  PlatformDefaultPackRecord,
  PlatformPacksRepository,
} from '../../../modules/admin/platform-packs.repository'

export class FakePlatformPacksRepository implements PlatformPacksRepository {
  readonly records = new Map<PlatformPackKind, PlatformDefaultPackRecord>()

  async list(): Promise<PlatformDefaultPackRecord[]> {
    return [...this.records.values()]
  }

  async find(kind: PlatformPackKind): Promise<PlatformDefaultPackRecord | undefined> {
    return this.records.get(kind)
  }

  async version(kind: PlatformPackKind): Promise<string | undefined> {
    return this.records.get(kind)?.id
  }

  async upsert(input: {
    content: Record<string, unknown>
    id: string
    kind: PlatformPackKind
    moduleCount: number
    promotedByUserId?: string
    sourceName?: string
    sourcePackageId?: string
    timestamp: string
  }): Promise<PlatformDefaultPackRecord> {
    const record: PlatformDefaultPackRecord = {
      content: input.content,
      id: input.id,
      kind: input.kind,
      moduleCount: input.moduleCount,
      ...(input.promotedByUserId ? { promotedByUserId: input.promotedByUserId } : {}),
      ...(input.sourceName ? { sourceName: input.sourceName } : {}),
      ...(input.sourcePackageId ? { sourcePackageId: input.sourcePackageId } : {}),
      updatedAt: input.timestamp,
    }
    this.records.set(input.kind, record)
    return record
  }

  async clear(kind: PlatformPackKind): Promise<boolean> {
    return this.records.delete(kind)
  }
}
