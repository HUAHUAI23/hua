/** Managed section predicates, title helpers, and group execution-mode conversion rules. */

import type { CanvasNode, CanvasSection } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { CanvasGroupKind } from './types.ts'

/**
 * Return true when a canvas node is a managed episode section (`node_group` with `config.section`).
 * @param node - Canvas node snapshot to inspect.
 * @returns True when `node` carries a `CanvasSection` configuration.
 */
export function isSectionNode(
  node: CanvasNode | undefined,
): node is CanvasNode & { readonly data: Extract<CanvasNode['data'], { readonly nodeType: 'node_group' }> & { readonly config: { readonly section: CanvasSection } } } {
  return Boolean(node?.data.nodeType === 'node_group' && node.data.config?.section)
}

/**
 * Check whether a group or leaf of `childType` may live inside `parent`.
 * Managed sections can hold both `flow_group` and ordinary `node_group` children;
 * ordinary `node_group` containers can hold `flow_group` children but not nested `node_group` containers.
 * @param childType - Node type of the child being placed or converted.
 * @param parentType - Node type of the enclosing parent, when grouped.
 * @param parentIsSection - Whether the enclosing parent is a managed episode section.
 * @returns True when Host canvas nesting invariants allow the parent-child pair.
 */
export function canParentCanvasGroup(
  childType: CanvasNode['data']['nodeType'],
  parentType: CanvasNode['data']['nodeType'] | undefined,
  parentIsSection = false,
): boolean {
  if ((childType !== 'flow_group' && childType !== 'node_group') || parentType === undefined) {
    return true
  }
  return parentType === 'node_group' && (childType === 'flow_group' || parentIsSection)
}

/**
 * Check whether an existing group node can switch its execution mode to `targetType`.
 * Managed sections themselves are durable stage boundaries and never convert.
 * @param nodes - Current canvas nodes.
 * @param groupId - Group node being converted.
 * @param targetType - Target group kind (`flow_group` or `node_group`).
 * @returns True when conversion preserves Host canvas nesting invariants.
 */
export function canConvertCanvasGroupMode(
  nodes: readonly CanvasNode[],
  groupId: NodeId,
  targetType: CanvasGroupKind,
): boolean {
  const group = nodes.find(node => node.id === groupId)
  if (!group || (group.data.nodeType !== 'flow_group' && group.data.nodeType !== 'node_group')) {
    return false
  }
  if (isSectionNode(group) || group.data.nodeType === targetType) {
    return false
  }
  const parent = group.frame.parentId ? nodes.find(node => node.id === group.frame.parentId) : undefined
  if (group.frame.parentId && !parent) {
    return false
  }
  const members = nodes.filter(node => node.frame.parentId === groupId)
  if (members.length === 0) {
    return false
  }
  return canParentCanvasGroup(targetType, parent?.data.nodeType, isSectionNode(parent))
    && !members.some(member => !canParentCanvasGroup(member.data.nodeType, targetType, false))
}

/**
 * Resolve the localized default title for a managed episode section.
 * @param section - Managed section descriptor.
 * @param messages - Localized titles for episode assets and episode shots sections.
 * @returns Localized section title.
 */
export function resolveSectionTitle(
  section: CanvasSection,
  messages: { readonly assets: string; readonly shots: string },
): string {
  return section.kind === 'episode_assets' ? messages.assets : messages.shots
}

/**
 * Format a localized `runSection` template containing `{count}`.
 * @param template - Localized template string such as `运行本组（{count}）`.
 * @param count - Number of compiled run targets in the section.
 * @returns Formatted button label.
 */
export function formatRunSectionLabel(template: string, count: number): string {
  return template.replace('{count}', String(count))
}
