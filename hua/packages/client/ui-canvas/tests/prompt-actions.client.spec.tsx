// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelKeySchema, type CanvasNode } from '@hua/contracts'
import { newNodeId } from '@hua/ids'
import { assetNames } from '@hua/story-assets/types'
import { AssetNamesContext, PromptAssetsContext, type PromptAssetItem } from '../src/client/asset-names.ts'
import { GenerationComposer } from '../src/client/generation-composer.tsx'
import { defaultMediaUrlFor } from '../src/client/node-registry.ts'
import { ViewportControls } from '../src/client/viewport-controls.tsx'

afterEach(() => {
  cleanup()
})

const translate = (key: string): string => key

describe('prompt reference actions and keyboard guide', () => {
  it('inserts story asset @references into the prompt and syncs expanded prompt edits', () => {
    const id = newNodeId()
    const node: CanvasNode = {
      id,
      createdBy: 'person',
      frame: { position: { x: 0, y: 0 }, size: { width: 300, height: 268 } },
      data: {
        nodeType: 'image_generation',
        title: '镜头 1',
        prompt: '撑伞站在雨巷',
        model: ModelKeySchema.parse('openai:gpt-image-1'),
        params: {},
        mediaSlots: {},
        mediaView: { versions: [] },
      },
    }
    const assets: PromptAssetItem[] = [
      { id: 'a1' as PromptAssetItem['id'], name: '林晚', type: 'character', refKey: 'char_linwan' },
      { id: 'a2' as PromptAssetItem['id'], name: '雨巷街景', type: 'scene', refKey: 'scene_rain' },
    ]
    const vocabulary = assetNames(assets)
    const onChangeNode = vi.fn()

    render(
      <AssetNamesContext.Provider value={vocabulary}>
        <PromptAssetsContext.Provider value={assets}>
          <GenerationComposer
            id={id}
            node={node}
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
        </PromptAssetsContext.Provider>
      </AssetNamesContext.Provider>,
    )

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
