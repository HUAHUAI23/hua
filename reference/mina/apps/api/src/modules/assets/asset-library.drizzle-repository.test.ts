import { describe, expect, test } from 'bun:test'

import type { MinaDbClient } from '../../db/client'
import { DrizzleAssetLibraryRepository } from './asset-library.drizzle-repository'

type SourceProjectRow = {
  assetCount: number
  id: string | null
  name: string | null
  updatedAt: Date | string | null
}

const dbReturningSourceProjectRows = (rows: SourceProjectRow[]): MinaDbClient => {
  const query = {
    from: () => query,
    groupBy: () => query,
    leftJoin: () => query,
    limit: () => Promise.resolve(rows),
    orderBy: () => query,
    where: () => query,
  }

  return {
    select: () => query,
  } as unknown as MinaDbClient
}

describe('DrizzleAssetLibraryRepository', () => {
  test('maps source project aggregate timestamps returned as strings', async () => {
    const repository = new DrizzleAssetLibraryRepository(dbReturningSourceProjectRows([
      {
        assetCount: 2,
        id: 'project_alpha',
        name: 'Campaign Alpha',
        updatedAt: '2026-06-18T12:50:34.596Z',
      },
      {
        assetCount: 1,
        id: 'project_beta',
        name: 'Campaign Beta',
        updatedAt: new Date('2026-06-18T12:51:00.000Z'),
      },
    ]))

    await expect(repository.listSourceProjects('account_test', 20)).resolves.toEqual([
      {
        assetCount: 2,
        id: 'project_alpha',
        name: 'Campaign Alpha',
        updatedAt: '2026-06-18T12:50:34.596Z',
      },
      {
        assetCount: 1,
        id: 'project_beta',
        name: 'Campaign Beta',
        updatedAt: '2026-06-18T12:51:00.000Z',
      },
    ])
  })
})
