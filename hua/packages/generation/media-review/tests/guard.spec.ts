import { expect, it } from 'vitest'
import { checkReviewSources, vendorReferences } from '../../../../scripts/verify-media-review.ts'

it('keeps the review service and task preparation independent of a specific provider', () => {
  expect(vendorReferences('src/example.ts', "const provider = '火山'\nconst format = 'Volcengine'")).toHaveLength(2)
  for (const name of ['Seedream', 'openai-images', 'google-genai', 'Veo', 'Gemini', 'GPT-Image', 'Imagen']) {
    expect(vendorReferences('src/example.tsx', `if (model === '${name}')`)).toHaveLength(1)
  }
  expect(vendorReferences('connections/connections/src/llm.ts', "case 'google':\ncase 'google':")).toHaveLength(1)
  expect(vendorReferences('src/services.css', ".mark[data-brand='volcengine'] {}")).toEqual(['src/services.css:1'])
  expect(checkReviewSources()).toEqual([])
})
