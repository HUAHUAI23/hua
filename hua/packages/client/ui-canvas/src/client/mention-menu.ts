/** 画布对话的引用分组与默认工作区文件过滤。 */
import type { InputTriggerCandidate } from '@deepseek-ai/dsh-client-ui-input-trigger/client'

const generated = new Set(['cordis.yml', 'cordis.patch.yml', 'package.json', 'pnpm-workspace.yaml'])

/** 仅隐藏桌面默认配置目录根部的应用文件。 */
export function arrangeReferences(
  rows: readonly InputTriggerCandidate[], workspace: string | undefined, query: string, bound: boolean,
): readonly InputTriggerCandidate[] {
  const visible = !query && workspace?.replaceAll('\\', '/').replace(/\/$/, '').endsWith('/profiles/hua')
    ? rows.filter(row => row.icon !== 'file' || row.description || !generated.has(row.name))
    : rows
  if (!bound) return visible
  return [...visible.filter(row => row.icon === 'session'), ...visible.filter(row => row.icon !== 'session')]
}
