import type { StorageObjectListQuery } from '@mina/contracts/modules/storage'

export const storageKeys = {
  all: ['account', 'storage'] as const,
  objectUsage: (mediaObjectId: string) => [...storageKeys.all, 'objects', mediaObjectId, 'usage'] as const,
  objects: (query: Partial<StorageObjectListQuery>) => [...storageKeys.all, 'objects', query] as const,
  usage: () => [...storageKeys.all, 'usage'] as const,
}
