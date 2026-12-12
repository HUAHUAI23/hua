import { describe, expect, test } from 'bun:test'

import { helpAreaOf } from './help-area'

describe('the page area', () => {
  test('follows the route', () => {
    expect(helpAreaOf('/')).toBe('home')
    expect(helpAreaOf('/canvas/wf_1')).toBe('canvas')
    expect(helpAreaOf('/account/ai-credentials')).toBe('account.ai_credentials')
    expect(helpAreaOf('/account/profile')).toBe('account.settings')
    expect(helpAreaOf('/studio/p_1/e_1')).toBe('studio.production')
    expect(helpAreaOf('/nowhere')).toBe('general')
  })
})
