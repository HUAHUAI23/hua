export const knowledgeKeys = { all: ['admin', 'knowledge'] as const, scope: (userId: string, sessionId: string) => ['admin', 'knowledge', userId, sessionId] as const }
