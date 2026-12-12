/**
 * The canvas nodes a canvas conversation message refers to, read from the
 * workflow the server holds and written out in full: the person selected
 * them so the assistant would see them, so nothing about them is cut.
 */
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { Task } from '@mina/contracts/modules/tasks'

import type { CanvasNodeFactsResolver } from '../chat/node-form-context'
import type { WorkflowNodeTaskRepository } from './repositories/workflow-node-task.repository'

interface WorkflowSnapshotReader {
  snapshotNodes(accountId: string, workflowId: string): Promise<WorkflowCanvasNode[]>
}

interface DocumentVersionReader {
  getDocument(accountId: string, documentId: string): Promise<{ title: string }>
  getVersion(accountId: string, documentId: string, version: number): Promise<{ content: string }>
}

const json = (value: unknown): string => JSON.stringify(value)

const taskLines = (task: Task | undefined): string[] => {
  if (!task) return ['latest run: none']
  const lines = [`latest run: ${task.status} (${task.kind}, ${task.provider}/${task.model}, ${task.createdAt})`]
  if (task.output) {
    const kinds = task.output.resources.reduce<Record<string, number>>((counts, resource) => {
      counts[resource.kind] = (counts[resource.kind] ?? 0) + 1
      return counts
    }, {})
    lines.push(`latest outputs: ${Object.entries(kinds).map(([kind, count]) => `${count} ${kind}`).join(', ') || 'none'}`)
  }
  return lines
}

export class WorkflowCanvasNodeFacts implements CanvasNodeFactsResolver {
  constructor(
    private readonly snapshots: WorkflowSnapshotReader,
    private readonly nodeTasks: Pick<WorkflowNodeTaskRepository, 'listNodeTaskLinks'>,
    private readonly documents: DocumentVersionReader,
  ) {}

  async read(accountId: string, workflowId: string, nodeIds: readonly string[]) {
    const all = await this.snapshots.snapshotNodes(accountId, workflowId)
    const byId = new Map(all.map(node => [node.id, node]))
    const selected = nodeIds.flatMap(id => byId.get(id) ?? [])
    const sections = await Promise.all(selected.map(node => this.describe(accountId, workflowId, node, all, 0)))
    const header = selected.length === 1
      ? 'The person is asking about this canvas node (as the canvas held it when they sent the message):'
      : `The person is asking about these ${selected.length} canvas nodes (as the canvas held them when they sent the message):`
    return {
      facts: [header, ...sections].join('\n\n'),
      nodes: selected.map(node => ({ id: node.id, nodeType: node.data.nodeType, title: node.data.title })),
    }
  }

  private async describe(accountId: string, workflowId: string, node: WorkflowCanvasNode, all: WorkflowCanvasNode[], depth: number): Promise<string> {
    const indent = '  '.repeat(depth)
    const lines = [`${indent}- node ${node.id} · ${node.data.nodeType} · "${node.data.title}"`]
    const add = (line: string) => lines.push(`${indent}  ${line}`)
    const data = node.data
    if (data.nodeType === 'image_generation' || data.nodeType === 'video_generation') {
      const task = data.config.task
      if (task) {
        add(`model: ${task.provider}/${task.model}`)
        add(`params: ${json(task.params)}`)
        add(`prompt:\n${task.prompt}`)
      } else add('not configured yet')
      for (const [slot, items] of Object.entries(data.mediaSlots ?? {})) {
        if (items?.length) add(`media ${slot}: ${items.map(item => item.source.type === 'node_output' ? `output of node ${item.source.nodeId}` : item.source.type).join(', ')}`)
      }
      const history = await this.nodeTasks.listNodeTaskLinks({ limit: 1, nodeId: node.id, workflowId })
      for (const line of taskLines(history.items[0]?.task)) add(line)
    } else if (data.nodeType === 'text') {
      add(`text:\n${data.config.text}`)
    } else if (data.nodeType === 'local_upload') {
      add(data.config.mediaObjectId ? `uploaded ${data.config.kind}: ${data.config.name ?? data.config.mediaObjectId}` : 'no file uploaded yet')
    } else if (data.nodeType === 'document_ref') {
      const [document, version] = await Promise.all([
        this.documents.getDocument(accountId, data.config.documentId).catch(() => undefined),
        this.documents.getVersion(accountId, data.config.documentId, data.config.version).catch(() => undefined),
      ])
      add(`document (${data.config.docType}, version ${data.config.version})${version ? `${document ? ` "${document.title}"` : ''}:\n${version.content}` : ': not readable'}`)
    } else {
      if (data.config.note) add(`note: ${data.config.note}`)
      const children = all.filter(child => child.parentId === node.id)
      if (children.length === 0) add('empty group')
      for (const child of children) lines.push(await this.describe(accountId, workflowId, child, all, depth + 1))
    }
    return lines.join('\n')
  }
}
