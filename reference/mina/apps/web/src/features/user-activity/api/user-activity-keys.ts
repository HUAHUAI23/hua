export const userActivityKeys = {
  all: ['admin', 'user-activity'] as const,
  overview: (query: unknown) => [...userActivityKeys.all, 'overview', query] as const,
  users: (query: unknown) => [...userActivityKeys.all, 'users', query] as const,
  visitors: (query: unknown) => [...userActivityKeys.all, 'visitors', query] as const,
}
