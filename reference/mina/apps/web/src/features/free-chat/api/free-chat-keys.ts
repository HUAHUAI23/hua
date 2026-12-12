/** TanStack Query keys of free chat. Message pages live under the chat runtime's thread key. */
export const freeChatKeys = {
  all: ['free-chat'] as const,
  /** Conversation search, optional project scope, and the unfiled-only sidebar scope. */
  conversations: (q?: string, projectId?: string, unfiled = false) => [...freeChatKeys.all, 'conversations', q ?? '', projectId ?? '', unfiled] as const,
  conversationLists: () => [...freeChatKeys.all, 'conversations'] as const,
  conversation: (id: string) => [...freeChatKeys.all, 'conversation', id] as const,
  messages: (id: string) => [...freeChatKeys.all, 'messages', id] as const,
  outline: (id: string) => [...freeChatKeys.all, 'outline', id] as const,
  outputs: (id: string) => [...freeChatKeys.all, 'outputs', id] as const,
  output: (id: string, outputId: string) => [...freeChatKeys.all, 'output', id, outputId] as const,
  accountOutputs: (q: string, exclude?: string) => [...freeChatKeys.all, 'account-outputs', exclude ?? '', q] as const,
  accountOutput: (outputId: string) => [...freeChatKeys.all, 'account-output', outputId] as const,
  carry: (id: string, laneId: string) => [...freeChatKeys.all, 'carry', id, laneId] as const,
  compactions: (id: string, laneId: string) => [...freeChatKeys.all, 'compactions', id, laneId] as const,
  versions: (id: string, messageId: string) => [...freeChatKeys.all, 'versions', id, messageId] as const,
  packs: () => [...freeChatKeys.all, 'packs'] as const,
  preset: (id: string) => [...freeChatKeys.all, 'preset', id] as const,
  settings: () => [...freeChatKeys.all, 'settings'] as const,
  projects: () => [...freeChatKeys.all, 'projects'] as const,
  project: (id: string) => [...freeChatKeys.all, 'projects', id] as const,
}
