import { expect, test } from 'bun:test'

import { resolveSelectionPopoverSide } from './DocumentPanel'

test('选区助手优先打开在拥有完整卡片空间的水平侧', () => {
  expect(resolveSelectionPopoverSide({
    desiredWidth: 540,
    left: 1500,
    top: 500,
    viewportHeight: 1080,
    viewportWidth: 1920,
  })).toBe('left')
  expect(resolveSelectionPopoverSide({
    desiredWidth: 540,
    left: 320,
    top: 500,
    viewportHeight: 1080,
    viewportWidth: 1920,
  })).toBe('right')
})

test('水平空间不足时选择可用空间更大的垂直方向', () => {
  expect(resolveSelectionPopoverSide({
    desiredWidth: 540,
    left: 390,
    top: 180,
    viewportHeight: 844,
    viewportWidth: 780,
  })).toBe('bottom')
  expect(resolveSelectionPopoverSide({
    desiredWidth: 540,
    left: 390,
    top: 700,
    viewportHeight: 844,
    viewportWidth: 780,
  })).toBe('top')
})

declare const Bun: { file(path: URL): { text(): Promise<string> } }

test('选区助手宽高受 Radix 实际可用区域约束', async () => {
  const source = await Bun.file(new URL('./DocumentPanel.tsx', import.meta.url)).text()
  expect(source).toContain('--radix-popover-content-available-height')
  expect(source).toContain('--radix-popover-content-available-width')
  expect(source).toContain('sticky="always"')
})

// Selection lifecycle and caret behavior are exercised by tests/script-editor-ui.spec.ts against production components.
