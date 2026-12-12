export const accountKeys = {
  all: ['account'] as const,
  aiCredentials: () => [...accountKeys.all, 'ai-credentials'] as const,
  aiPlatform: () => ['platform', 'ai-settings'] as const,
  aiPlatformReadiness: () => [...accountKeys.aiPlatform(), 'readiness'] as const,
  billing: () => [...accountKeys.all, 'billing'] as const,
  billingOverview: () => [...accountKeys.billing(), 'overview'] as const,
  billingTrend: (range: string) => [...accountKeys.billing(), 'trend', range] as const,
  billingTransactionDetail: (id: string) => [...accountKeys.billing(), 'transactions', id] as const,
  billingTransactions: (filters: Record<string, string | number | undefined>) =>
    [...accountKeys.billing(), 'transactions', filters] as const,
  profile: () => [...accountKeys.all, 'profile'] as const,
}
