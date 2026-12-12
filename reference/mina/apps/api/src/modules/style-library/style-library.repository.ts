import type { StyleLibraryAdminInput, StyleLibraryItem, StyleLibraryListQuery, StyleLibraryTag, StyleLibraryTagAdminInput } from '@mina/contracts/modules/style-library'

export interface StyleLibraryRepository {
  list(query: StyleLibraryListQuery, includeUnpublished?: boolean): Promise<StyleLibraryItem[]>
  find(id: string, includeUnpublished?: boolean): Promise<StyleLibraryItem | undefined>
  create(input: StyleLibraryAdminInput & { id: string; actorUserId: string; timestamp: string }): Promise<StyleLibraryItem>
  update(id: string, input: StyleLibraryAdminInput & { actorUserId: string; timestamp: string }): Promise<StyleLibraryItem | undefined>
  remove(id: string, timestamp: string): Promise<boolean>
  permanentRemovalMedia(id: string): Promise<Array<{ id: string; accountId: string }> | undefined>
  permanentlyRemove(id: string): Promise<boolean>
  mediaOwner(templateId: string, mediaObjectId: string): Promise<string | undefined>
  listTags(): Promise<StyleLibraryTag[]>
  createTag(input: StyleLibraryTagAdminInput & { id: string; timestamp: string }): Promise<StyleLibraryTag>
  updateTag(id: string, input: StyleLibraryTagAdminInput & { timestamp: string }): Promise<StyleLibraryTag | undefined>
  removeTag(id: string): Promise<boolean>
}
