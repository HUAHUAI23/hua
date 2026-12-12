/** An estimate reads as one: 860, 8.4K, 1.2M. */
export const formatTokens = (value: number): string =>
  value < 1_000 ? String(value) : value < 1_000_000 ? `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)}K` : `${(value / 1_000_000).toFixed(1)}M`
