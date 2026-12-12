/** TanStack Query keys of agents. A session's message pages live under `messages`. */
export const agentKeys = {
  all: ['agents'] as const,
  catalog: () => [...agentKeys.all, 'catalog'] as const,
  sessions: (agentKey?: string) => [...agentKeys.all, 'sessions', agentKey ?? ''] as const,
  session: (id: string) => [...agentKeys.all, 'session', id] as const,
  messages: (id: string) => [...agentKeys.all, 'messages', id] as const,
  workspace: (id: string, pack: string) => [...agentKeys.all, 'workspace', id, pack] as const,
}
