export interface KnowledgeDocumentStore {
  /** Saves and reads back the actual object before returning its durable key. */
  storeText(text: string): Promise<{ objectKey: string; originalHash: string }>
  storeRaw(body: Uint8Array, extension: string, contentType: string): Promise<{ objectKey: string; originalHash: string }>
  read(objectKey: string): Promise<{ body: Uint8Array; contentType: string }>
  discard(objectKey: string): Promise<void>
}
