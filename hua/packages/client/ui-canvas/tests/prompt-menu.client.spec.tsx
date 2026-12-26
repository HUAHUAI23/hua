// @vitest-environment jsdom
/** Scope the shortcut to the assistant alongside the canvas. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MainPanelId, PanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PromptMenu } from '../src/client/prompt-menu.tsx'

afterEach(cleanup)

it('links the canvas assistant to the selected capability only on the canvas', () => {
  let snapshot: PanelInfo = { activePanelId: null }
  const panel = { getSnapshot: () => snapshot, subscribe: () => () => {} }
  const openPrompt = vi.fn()
  const props = { panel, openPrompt, t: (key: string) => key }
  const view = render(<PromptMenu {...props} />)
  expect(screen.queryByLabelText('promptsNav')).toBeNull()
  snapshot = { activePanelId: brandString<MainPanelId>('hua-canvas') }
  view.rerender(<PromptMenu {...props} />)
  fireEvent.click(screen.getByLabelText('promptsNav'))
  expect(screen.getAllByRole('menuitem')).toHaveLength(7)
  fireEvent.click(screen.getByText('storyboardTitle'))
  expect(openPrompt).toHaveBeenCalledWith('storyboard')
})
