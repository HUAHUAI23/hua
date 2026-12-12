export interface KnowledgeLayoutRequest {
  requestId: number
  nodes: { id: string; width: number; height: number }[]
  edges: { id: string; source: string; target: string }[]
  fixed: Record<string, { x: number; y: number }>
}
export interface KnowledgeLayoutResponse { requestId: number; positions?: Record<string, { x: number; y: number }>; error?: string }
