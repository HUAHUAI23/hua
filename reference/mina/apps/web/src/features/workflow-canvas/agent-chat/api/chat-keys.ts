/** Builds stable TanStack Query keys for canvas, stage, node, and document-selection chats. */
import type { ChatThreadPurpose } from '@mina/contracts/modules/chat'

/**
 * A thread list is scoped to a canvas (workflowId) or a project. Purpose
 * separates stage, node-form, and document-selection conversations;
 * ordinary canvas chat passes none.
 */
export interface ChatThreadScope {
  nodeId?: string
  projectId?: string
  purpose?: ChatThreadPurpose
  workflowId?: string
}

const scopeSegment = (scope: ChatThreadScope): string =>
  [
    scope.workflowId ? `workflow:${scope.workflowId}` : `project:${scope.projectId ?? ''}`,
    scope.purpose ?? '',
    scope.nodeId ?? '',
  ].join('|')

export const chatKeys = {
  all: ['chat'] as const,
  threadRoot: (scope: ChatThreadScope) => [...chatKeys.all, 'scope', scopeSegment(scope)] as const,
  threads: (scope: ChatThreadScope) => [...chatKeys.threadRoot(scope), 'threads'] as const,
  messages: (threadId: string) => [...chatKeys.all, 'thread', threadId, 'messages'] as const,
}

export const agentKeys = {
  all: ['agent'] as const,
  chains: () => [...agentKeys.all, 'chains'] as const,
  plan: (planId: string) => [...agentKeys.all, 'plan', planId] as const,
}
