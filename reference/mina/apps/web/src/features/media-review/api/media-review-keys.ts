export const mediaReviewKeys = {
  all: ['media-review'] as const,
  availability: () => [...mediaReviewKeys.all, 'availability'] as const,
  bindings: (scope: 'account' | 'platform') => [...mediaReviewKeys.all, 'bindings', scope] as const,
}
