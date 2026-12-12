import type { GenerationProfileScope } from '@mina/contracts/modules/agent/generation-profile'

/**
 * One key tree for every generation-defaults read, so saving any layer can
 * invalidate everything that resolves through it (a project layer changes
 * what each of its canvases inherits).
 */
export const generationProfileKeys = {
  all: ['generation-profile'] as const,
  account: () => [...generationProfileKeys.all, 'account'] as const,
  layer: (scope: GenerationProfileScope) => [...generationProfileKeys.all, 'layer', scope.type, scope.id] as const,
  resolved: (scope: { projectId?: string | undefined; workflowId?: string | undefined }) =>
    [...generationProfileKeys.all, 'resolved', scope.projectId ?? '', scope.workflowId ?? ''] as const,
}
