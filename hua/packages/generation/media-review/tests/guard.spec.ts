import { expect, it } from 'vitest'
import { checkReviewSources, vendorReferences } from '../../../../scripts/verify-media-review.ts'

it('keeps the review service and task preparation independent of a specific provider', () => {
  expect(vendorReferences('src/example.ts', "const provider = '火山'\nconst format = 'Volcengine'")).toHaveLength(2)
  expect(checkReviewSources()).toEqual([])
})
