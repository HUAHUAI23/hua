import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { NodeProps } from '@xyflow/react'
import { ExternalLink, FileText } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { Badge } from '@mina/ui/components/badge'

import { useMessages } from '../../../../app/i18n-provider'
import { getStoryDocument } from '../../../series-studio/api/story-documents.client'
import { studioKeys } from '../../../series-studio/api/studio-keys'
import type { DocumentRefFlowNode } from '../../domain/flow-types'

const documentSummary = (content: string): string =>
  content
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[#*_`>-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export function DocumentRefNode({ data }: NodeProps<DocumentRefFlowNode>) {
  const m = useMessages()
  const documentQuery = useQuery({
    queryFn: () => getStoryDocument(data.documentId),
    queryKey: studioKeys.document(data.documentId),
    staleTime: 10_000,
  })
  const document = documentQuery.data?.item
  const typeLabel = data.docType === 'episode_script'
    ? m.workflow_canvas_document_episode_script()
    : data.docType === 'storyboard'
      ? m.workflow_canvas_document_storyboard()
      : m.workflow_canvas_document_reference()
  const openTarget = document?.scope.type === 'project' && document.episodeId
    ? { episodeId: document.episodeId, projectId: document.scope.id }
    : undefined

  return (
    <article className="flex h-full flex-col gap-2 rounded-md border border-border bg-surface-container-lowest p-3 text-foreground shadow-sm">
      <header className="flex items-center gap-2">
        <FileText aria-hidden="true" className="size-4 text-foreground-secondary" />
        <strong className="min-w-0 flex-1 truncate text-sm">{document?.title ?? data.title}</strong>
        <span className="text-xs tabular-nums text-muted-foreground">v{document?.version ?? data.version}</span>
      </header>
      <div className="flex items-center gap-1.5">
        <Badge variant="secondary">@{typeLabel}</Badge>
      </div>
      <p className="m-0 line-clamp-3 flex-1 text-xs leading-5 text-muted-foreground">
        {document ? documentSummary(document.content) || m.workflow_canvas_document_reference() : m.workflow_canvas_document_reference()}
      </p>
      {openTarget ? (
        <Button asChild className="self-start" size="sm" variant="outline">
          <Link
            params={openTarget}
            search={{ tab: data.docType === 'storyboard' ? 'storyboard' : 'script' }}
            to="/studio/$projectId/$episodeId"
          >
            <ExternalLink aria-hidden="true" />
            {m.workflow_canvas_document_open()}
          </Link>
        </Button>
      ) : null}
    </article>
  )
}
