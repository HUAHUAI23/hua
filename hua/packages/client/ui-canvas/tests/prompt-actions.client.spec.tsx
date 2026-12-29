// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelKeySchema, type CanvasNode } from '@hua/contracts'
import { newNodeId } from '@hua/ids'
import { assetNames } from '@hua/story-assets/types'
import { AssetNamesContext, PromptAssetsContext, type PromptAssetItem } from '../src/client/asset-names.ts'
import { CanvasEdits } from '../src/client/editor-draft.ts'
import { createPendingNodeEditStore } from '../src/client/pending-edits.ts'
import { GenerationComposer } from '../src/client/generation-composer.tsx'
import { defaultMediaUrlFor } from '../src/client/node-registry.ts'
import { ViewportControls } from '../src/client/viewport-controls.tsx'

afterEach(() => {
  cleanup()
})

const translate = (key: string): string => key

describe('prompt reference actions and keyboard guide', () => {
  function renderComposer(nodeType: 'image_generation' | 'video_generation' = 'image_generation') {
    const edits = createPendingNodeEditStore()
    const id = newNodeId()
    const node = {
      id,
      createdBy: 'person',
      frame: { position: { x: 0, y: 0 }, size: { width: 300, height: 268 } },
      data: {
        nodeType,
        title: '镜头 1',
        prompt: '撑伞站在雨巷',
        model: ModelKeySchema.parse('openai:gpt-image-1'),
        params: {},
        mediaSlots: {},
        mediaView: { versions: [] },
      },
    } satisfies CanvasNode
    const assets: PromptAssetItem[] = [
      { id: 'a1' as PromptAssetItem['id'], name: '林晚', type: 'character', refKey: 'char_linwan' },
      { id: 'a2' as PromptAssetItem['id'], name: '雨巷街景', type: 'scene', refKey: 'scene_rain' },
    ]
    const vocabulary = assetNames(assets)
    const onChangeNode = vi.fn()

    const composer = (prompt: string) => (
      <AssetNamesContext.Provider value={vocabulary}>
        <PromptAssetsContext.Provider value={assets}>
          <CanvasEdits.Provider value={edits}>
            <GenerationComposer
              id={id}
              node={{ ...node, data: { ...node.data, prompt } }}
              urlFor={defaultMediaUrlFor}
              t={translate}
              models={[{
                key: ModelKeySchema.parse('openai:gpt-image-1'),
                kind: 'image',
                displayName: 'GPT Image 1',
                ui: { defaults: {}, fields: [] },
              }]}
              onChangeNode={onChangeNode}
            />
          </CanvasEdits.Provider>
        </PromptAssetsContext.Provider>
      </AssetNamesContext.Provider>
    )

    const view = render(composer(node.data.prompt))
    return { onChangeNode, edits, id, deselect: () => { view.rerender(<></>) }, update: (prompt: string) => { view.rerender(composer(prompt)) } }
  }

  it('inserts story asset @references into the prompt and syncs expanded prompt edits', () => {
    const { onChangeNode } = renderComposer()
    const insertBtn = screen.getByRole('button', { name: 'insertAssetRef' })
    fireEvent.click(insertBtn)
    const option = screen.getByRole('menuitem', { name: /@林晚/ })
    fireEvent.click(option)

    expect(onChangeNode).toHaveBeenCalledWith(expect.objectContaining({
      prompt: '撑伞站在雨巷 @char_linwan',
    }))

    const expandBtn = screen.getByRole('button', { name: 'expandPrompt' })
    fireEvent.click(expandBtn)
    const dialog = screen.getByRole('dialog')
    const dialogInput = dialog.querySelector('textarea')!
    fireEvent.change(dialogInput, { target: { value: '@林晚 在 @雨巷街景 抬头看霓虹灯' } })
    expect(onChangeNode).toHaveBeenLastCalledWith(expect.objectContaining({
      prompt: '@char_linwan 在 @scene_rain 抬头看霓虹灯',
    }))
  })

  it('replaces a selection with a reference and undoes it without running the node', () => {
    const { onChangeNode } = renderComposer()
    fireEvent.click(screen.getByRole('button', { name: 'expandPrompt' }))
    const dialog = within(screen.getByRole('dialog'))
    const field = dialog.getByRole<HTMLTextAreaElement>('textbox')
    field.setSelectionRange(3, 6)
    fireEvent.click(dialog.getByRole('button', { name: '@雨巷街景' }))
    expect(field.value).toBe('撑伞站 @雨巷街景 ')
    expect(onChangeNode).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: '撑伞站 @scene_rain ' }))
    fireEvent.click(dialog.getByRole('button', { name: 'keyboard_guide_edit_undo' }))
    expect(field.value).toBe('撑伞站在雨巷')
    fireEvent.keyDown(field, { key: 'z', ctrlKey: true, shiftKey: true })
    expect(field.value).toBe('撑伞站 @雨巷街景 ')
  })

  it.each(['image_generation', 'video_generation'] as const)('restores unresolved %s drafts in either editor after reselection', async kind => {
    const { onChangeNode, update, deselect, edits, id } = renderComposer(kind)
    fireEvent.click(screen.getByRole('button', { name: 'expandPrompt' }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'mine' } })
    update('mine')
    update('other')
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'draft @林晚' } })
    fireEvent.click(dialog.getByRole('button', { name: 'close' }))
    deselect()
    await expect(edits.flush(id)).rejects.toMatchObject({ code: 'HUA_CANVAS_SAVE_FAILED' })
    update('latest')
    expect(screen.getByLabelText('prompt')).toHaveProperty('value', 'draft @林晚')
    expect(screen.getByText('latest')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'expandPrompt' }))
    const reopened = within(screen.getByRole('dialog'))
    expect(reopened.getByRole('textbox')).toHaveProperty('value', 'draft @林晚')
    fireEvent.click(reopened.getByRole('button', { name: 'keepPrompt' }))
    expect(onChangeNode).toHaveBeenCalledTimes(2)
    expect(onChangeNode).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: 'draft @char_linwan' }))
    await edits.flush(id)
  })

  it.each(['keepPrompt', 'viewPrompt'])('protects expanded edits and asset insertion until %s', choice => {
    const { onChangeNode, update } = renderComposer()
    fireEvent.click(screen.getByRole('button', { name: 'expandPrompt' }))
    const dialog = within(screen.getByRole('dialog'))
    const field = dialog.getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.change(field, { target: { value: 'mine' } })
    update('mine')
    update('AGENT')
    expect(field.value).toBe('mine')
    expect(dialog.getByText('AGENT')).toBeTruthy()
    fireEvent.change(field, { target: { value: 'draft' } })
    fireEvent.click(dialog.getByRole('button', { name: '@林晚' }))
    update('latest')
    expect(dialog.getByText('latest')).toBeTruthy()
    expect(field.value).toBe('draft @林晚 ')
    expect(onChangeNode).toHaveBeenCalledTimes(1)
    fireEvent.click(dialog.getByRole('button', { name: choice }))
    expect(dialog.queryByText('newerPrompt')).toBeNull()
    if (choice === 'keepPrompt') {
      expect(onChangeNode).toHaveBeenCalledTimes(2)
      expect(onChangeNode).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: 'draft @char_linwan ' }))
    } else {
      expect(field.value).toBe('latest')
      expect(onChangeNode).toHaveBeenCalledTimes(1)
    }
  })

  it('lists select-all, copy, paste, and escape shortcuts in the keyboard guide', () => {
    if (!('showModal' in HTMLDialogElement.prototype)) {
      Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.setAttribute('open', '')
        },
      })
    }
    render(
      <ViewportControls
        t={translate}
        zoom={1}
        mapOpen={false}
        toggleMap={vi.fn()}
        zoomIn={vi.fn()}
        zoomOut={vi.fn()}
        zoomTo={vi.fn()}
        fit={vi.fn()}
        focusPane={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'shortcuts' }))
    expect(screen.getByText('keyboard_guide_select_all')).toBeTruthy()
    expect(screen.getByText('copyNodes')).toBeTruthy()
    expect(screen.getByText('pasteNodes')).toBeTruthy()
  })
})
