import { expect, test } from 'bun:test'

import {
  formatFullscreenMediaTime,
  fullscreenMediaViewerClassNames,
} from './FullscreenMediaViewer'

test('fullscreen media viewer constrains the media stage for responsive previews', () => {
  expect(fullscreenMediaViewerClassNames.dialog).toContain('h-dvh')
  expect(fullscreenMediaViewerClassNames.dialog).toContain('gap-0')
  expect(fullscreenMediaViewerClassNames.dialog).toContain('overflow-hidden')
  expect(fullscreenMediaViewerClassNames.shell).toContain('grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)]')
  expect(fullscreenMediaViewerClassNames.viewport).toContain('grid min-h-0 min-w-0 overflow-hidden')
  expect(fullscreenMediaViewerClassNames.mediaFrame).toContain('grid h-full min-h-0 w-full min-w-0 place-items-center overflow-hidden')
  expect(fullscreenMediaViewerClassNames.mediaFrame).toContain('relative')
  expect(fullscreenMediaViewerClassNames.dialog).toContain('dark')
  expect(fullscreenMediaViewerClassNames.dialog).toContain('rounded-none border-0')
  expect(fullscreenMediaViewerClassNames.mediaFrame).not.toContain('shadow-floating')
  expect(fullscreenMediaViewerClassNames.header).toContain('h-12')
  expect(fullscreenMediaViewerClassNames.media).toContain('block h-full max-h-full min-h-0 w-full min-w-0 max-w-full object-contain')
  expect(fullscreenMediaViewerClassNames.videoControls).toContain('absolute')
  expect(fullscreenMediaViewerClassNames.videoProgress).toContain('slider-range')
})

test('fullscreen media viewer formats media time for the custom controls', () => {
  expect(formatFullscreenMediaTime(0)).toBe('0:00')
  expect(formatFullscreenMediaTime(9.8)).toBe('0:09')
  expect(formatFullscreenMediaTime(61)).toBe('1:01')
  expect(formatFullscreenMediaTime(Number.POSITIVE_INFINITY)).toBe('0:00')
})
