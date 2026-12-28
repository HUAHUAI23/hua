/** Share only public media metadata with the client. */
import type { CanvasId, MediaObjectId, ProjectId } from '@hua/ids'

export interface MediaFilter {
  readonly kind?: 'image' | 'video' | 'audio' | 'movie'
  readonly source?: 'generated' | 'upload'
  readonly projectId?: ProjectId
  readonly canvasId?: CanvasId
  readonly search?: string
  readonly cursor?: string
  readonly limit?: number
}

/** Version observed when the user selected a local original. */
export interface LibrarySelection {
  readonly id: MediaObjectId
  readonly revision: number
}

export interface LibraryMedia extends LibrarySelection {
  readonly model?: string
  readonly prompt?: string
  readonly sourceCanvasId?: CanvasId
  readonly kind: 'image' | 'video' | 'audio' | 'movie'
  readonly source: 'generated' | 'upload'
  readonly title: string
  readonly mime: string
  readonly createdAt: number
  readonly width: number | null
  readonly height: number | null
  readonly durationMs: number | null
  readonly projectIds: ProjectId[]
  readonly canvasIds: CanvasId[]
}

export interface MediaPage {
  readonly items: LibraryMedia[]
  readonly next?: string
}
