export const styleLibraryKeys = { all: ['style-library'] as const, list: (query: { q?: string; tag?: string } = {}) => [...styleLibraryKeys.all, query] as const }
