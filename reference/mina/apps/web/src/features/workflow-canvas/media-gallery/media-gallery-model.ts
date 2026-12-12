import type {
  WorkflowMediaGalleryExportItem,
  WorkflowMediaGalleryResource,
} from '@mina/contracts/modules/workflows'

export const gallerySelectionKey = (item: WorkflowMediaGalleryExportItem): string =>
  item.taskId && item.resourceId
    ? `task:${item.taskId}:${item.resourceId}`
    : `media:${item.mediaObjectId ?? ''}`

export const galleryExportItem = (
  nodeId: string,
  item: WorkflowMediaGalleryResource,
): WorkflowMediaGalleryExportItem | undefined => {
  if (!item.resource.mediaObjectId) return undefined
  return item.taskId
    ? {
        nodeId,
        taskId: item.taskId,
        resourceId: item.resource.id,
        ...(item.resource.mediaObjectId ? { mediaObjectId: item.resource.mediaObjectId } : {}),
      }
    : { nodeId, mediaObjectId: item.resource.mediaObjectId }
}
