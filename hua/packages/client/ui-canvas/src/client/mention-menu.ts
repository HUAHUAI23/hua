/** 画布对话的引用分组与默认工作区文件过滤。 */
import type { InputTriggerCandidate } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { DocumentScope } from '@hua/documents/types'
import type { CanvasId, ProjectId } from '@hua/ids'

/** 画布面板创建的文档与作品共享文档分别按所属范围查询。 */
export async function listMentionDocuments<T extends { readonly title: string }>(
  canvas: { readonly id: CanvasId; readonly projectId?: ProjectId }, query: string,
  list: (scope: DocumentScope) => Promise<readonly T[]>,
): Promise<readonly T[]> {
  const scopes: DocumentScope[] = [{ kind: 'canvas', id: canvas.id }]
  if (canvas.projectId) scopes.push({ kind: 'project', id: canvas.projectId })
  const documents = await Promise.all(scopes.map(scope => list(scope)))
  const keyword = query.toLowerCase()
  return documents.flat().filter(doc => doc.title.toLowerCase().includes(keyword))
}

const generated = new Set(['cordis.yml', 'cordis.patch.yml', 'package.json', 'pnpm-workspace.yaml'])

/** 仅隐藏桌面默认配置目录根部的应用文件。 */
export function arrangeReferences(
  rows: readonly InputTriggerCandidate[], workspace: string | undefined, query: string, bound: boolean,
  desktopProfileDir?: string,
): readonly InputTriggerCandidate[] {
  const normalize = (path: string) => path.replaceAll('\\', '/').replace(/\/$/, '')
  const visible = !query && workspace && desktopProfileDir && normalize(workspace) === normalize(desktopProfileDir)
    ? rows.filter(row => row.icon !== 'file' || row.description || !generated.has(row.name))
    : rows
  if (!bound) return visible
  return [...visible.filter(row => row.icon === 'session'), ...visible.filter(row => row.icon !== 'session')]
}
