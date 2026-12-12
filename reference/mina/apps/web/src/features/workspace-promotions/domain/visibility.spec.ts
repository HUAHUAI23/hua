import { describe, expect, test } from 'bun:test'

import { cooldownMs, isWorkspacePromotionPath } from './visibility'

describe('workspace promotion visibility', () => {
  test('covers workspace modules and excludes account/chat/admin', () => {
    expect(isWorkspacePromotionPath('/projects')).toBe(true)
    expect(isWorkspacePromotionPath('/projects_/project-1/story-assets')).toBe(true)
    expect(isWorkspacePromotionPath('/studio/project-1')).toBe(true)
    expect(isWorkspacePromotionPath('/canvas/workflow-1')).toBe(true)
    expect(isWorkspacePromotionPath('/assets')).toBe(true)
    expect(isWorkspacePromotionPath('/market/listing-1')).toBe(true)
    expect(isWorkspacePromotionPath('/chat')).toBe(false)
    expect(isWorkspacePromotionPath('/chat_/presets')).toBe(false)
    expect(isWorkspacePromotionPath('/community/channel')).toBe(false)
    expect(isWorkspacePromotionPath('/account/billing')).toBe(false)
    expect(isWorkspacePromotionPath('/admin/workspace-promotions')).toBe(false)
  })

  test('maps operator-friendly cooldown labels to exact durations', () => {
    expect(cooldownMs('3h')).toBe(10_800_000)
    expect(cooldownMs('6h')).toBe(21_600_000)
    expect(cooldownMs('1d')).toBe(86_400_000)
  })
})
