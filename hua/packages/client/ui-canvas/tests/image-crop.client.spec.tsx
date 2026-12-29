// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ModelKeySchema } from '@hua/contracts'
import { newCanvasId, newEdgeId, newMediaObjectId, newNodeId, newSlotItemId } from '@hua/ids'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyCropPointerDrag,
  fitAspectCropBox,
  resolveVideoModelCropWarnings,
} from '../src/client/crop-geometry.ts'
import { kitZh } from '@hua/ui-kit/client'
import { ImageCropDialog } from '../src/client/image-crop-dialog.tsx'
import type { CanvasTranslate } from '../src/client/node-registry.ts'
import type { GenerationModelOption } from '../src/types.ts'

afterEach(() => {
  cleanup()
})

const testZh: Record<string, string> = {
  ...kitZh,
  cancel: '取消',
  cropImage: '裁切',
  cropRatio: '裁切比例',
  cropRatioFree: '自由',
  cropRatioOriginal: '原比例',
  cropReset: '重置',
  cropOriginalDimensions: '原图 {width} × {height} px',
  cropSelectionLabel: '裁切选框（{width} × {height} px）',
  cropLoadingImage: '正在加载原图…',
  cropBelowVideoMin: '当前裁切尺寸（{width} × {height} px）小于视频模型 {model} 的最低要求（{minWidth} × {minHeight} px）',
  cropSaveFailed: '未能生成裁切版本，请确认原图仍可用后重试',
  cropKeyboardHint: '方向键微调 · Shift+方向键 10 px · Esc 取消',
  confirmCrop: '确定',
  croppingImage: '裁切中…',
  previewFailed: '加载预览失败',
}

function makeTranslator(): CanvasTranslate {
  return ((key: string, params?: Record<string, string | number>) => {
    let text = testZh[key] ?? key
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{${k}}`, String(v))
      }
    }
    return text
  }) as CanvasTranslate
}

const seedanceModelKey = ModelKeySchema.parse('video/volcengine/doubao-seedance-2-5-260628')
const veoModelKey = ModelKeySchema.parse('video/google/veo-3.1-generate-preview')

const videoModels: readonly GenerationModelOption[] = [
  {
    key: seedanceModelKey,
    kind: 'video',
    displayName: 'Seedance 2.5',
    ui: { defaults: {}, fields: [] },
    capabilities: { outputKind: 'video', minInputImageWidth: 300, minInputImageHeight: 300 },
  },
  {
    key: veoModelKey,
    kind: 'video',
    displayName: 'Veo 3.1',
    ui: { defaults: {}, fields: [] },
    capabilities: { outputKind: 'video', minInputImageWidth: 320, minInputImageHeight: 320 },
  },
]

describe('crop-geometry and ImageCropDialog', () => {
  it('supports all seven aspect presets, locked-ratio pointer resizing, and downstream/default video minimum warnings', () => {
    const bounds = { width: 1200, height: 800 }
    expect(fitAspectCropBox(bounds, 'original')).toEqual({ x: 0, y: 0, width: 1200, height: 800 })
    expect(fitAspectCropBox(bounds, '1:1')).toEqual({ x: 200, y: 0, width: 800, height: 800 })
    expect(fitAspectCropBox(bounds, '16:9')).toEqual({ x: 0, y: 63, width: 1200, height: 675 })
    expect(fitAspectCropBox(bounds, '9:16')).toEqual({ x: 375, y: 0, width: 450, height: 800 })
    expect(fitAspectCropBox(bounds, '4:3')).toEqual({ x: 67, y: 0, width: 1067, height: 800 })
    expect(fitAspectCropBox(bounds, '3:4')).toEqual({ x: 300, y: 0, width: 600, height: 800 })

    // Locked 1:1 SE resize shrinks both axes identically.
    const resized = applyCropPointerDrag(bounds, { x: 200, y: 0, width: 800, height: 800 }, 'se', -520, -400, '1:1')
    expect(resized).toEqual({ x: 200, y: 0, width: 280, height: 280 })

    const imgNodeId = newNodeId()
    const videoNodeId = newNodeId()
    const slotItemId = newSlotItemId()
    const warnings = resolveVideoModelCropWarnings({
      nodeId: imgNodeId,
      rect: { x: 0, y: 0, width: 280, height: 400 },
      nodes: [
        {
          id: imgNodeId,
          createdBy: 'person',
          frame: { position: { x: 0, y: 0 } },
          data: { nodeType: 'image_generation', title: '镜头 1', prompt: '', params: {}, mediaSlots: {}, mediaView: { versions: [] } },
        },
        {
          id: videoNodeId,
          createdBy: 'person',
          frame: { position: { x: 500, y: 0 } },
          data: {
            nodeType: 'video_generation',
            title: '视频 1',
            prompt: '',
            model: veoModelKey,
            params: {},
            mediaSlots: { firstFrame: [{ id: slotItemId, order: 0, required: true, source: { type: 'node_output', nodeId: imgNodeId } }] },
            mediaView: { versions: [] },
          },
        },
      ],
      edges: [{ id: newEdgeId(), kind: 'media', source: imgNodeId, target: videoNodeId, targetSlot: 'firstFrame', targetSlotItemId: slotItemId }],
      models: videoModels,
      defaultVideoModelKey: seedanceModelKey,
    })
    expect(warnings).toEqual([
      { modelKey: veoModelKey, modelName: 'Veo 3.1', minWidth: 320, minHeight: 320 },
    ])
  })

  it('renders 960px dialog, updates live dimensions, warns below video model minimum, asks before discarding on Escape, and submits crop', async () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const mediaId = newMediaObjectId()
    const onClose = vi.fn()
    const onCrop = vi.fn(() => Promise.resolve({
      canvasId,
      seq: 3,
      nodeId,
      sourceNodeId: nodeId,
      sourceMediaId: mediaId,
      mediaId: newMediaObjectId(),
      width: 280,
      height: 280,
      rect: { x: 10, y: 0, width: 280, height: 280 },
      versionNumber: 2,
    }))

    render(
      <ImageCropDialog
        canvasId={canvasId}
        target={{ nodeId, mediaId, title: '雨巷定场镜头' }}
        nodes={[]}
        edges={[]}
        models={videoModels}
        defaultVideoModelKey={seedanceModelKey}
        urlFor={id => `/hua/media/${id}`}
        t={makeTranslator()}
        onCrop={onCrop}
        onClose={onClose}
      />,
    )

    const dialog = screen.getByTestId('canvas-image-crop-dialog')
    expect(dialog).toBeTruthy()

    const img = screen.getByAltText('雨巷定场镜头') as HTMLImageElement
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 800 })
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 600 })
    fireEvent.load(img)

    expect(screen.getByTestId('crop-dimensions').textContent).toBe('800 × 600 px')
    expect(screen.queryByTestId('crop-video-min-warning')).toBeNull()

    // Select 1:1 preset -> 600 x 600 centered at (100, 0).
    fireEvent.click(screen.getByRole('radio', { name: '1:1' }))
    expect(screen.getByTestId('crop-dimensions').textContent).toBe('600 × 600 px')

    // Drag SE handle to shrink below Seedance 300x300 minimum.
    const stage = screen.getByTestId('crop-image-stage')
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, toJSON: () => ({}),
    })
    const seHandle = stage.querySelector('[data-crop-handle="se"]') as HTMLElement
    fireEvent.pointerDown(seHandle, { button: 0, pointerId: 1, clientX: 350, clientY: 300 })
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 190, clientY: 140 })
    fireEvent.pointerUp(stage, { pointerId: 1 })

    expect(screen.getByTestId('crop-dimensions').textContent).toBe('280 × 280 px')
    expect(screen.getByTestId('crop-video-min-warning').textContent).toContain('Seedance 2.5')
    expect(screen.getByTestId('crop-video-min-warning').textContent).toContain('300 × 300')

    // Nudge 10 px right with Shift + ArrowRight.
    const selectionBox = screen.getByTestId('crop-selection-box')
    fireEvent.keyDown(selectionBox, { key: 'ArrowRight', shiftKey: true })

    // Escape while dirty asks discard confirmation before closing.
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain(kitZh.kitDiscardQuestion)
    fireEvent.click(screen.getByRole('button', { name: kitZh.kitDiscardKeep }))
    expect(onClose).not.toHaveBeenCalled()

    // Confirm crop sends exact pixels and closes on success.
    fireEvent.click(screen.getByTestId('crop-confirm-button'))
    await waitFor(() => {
      expect(onCrop).toHaveBeenCalledOnce()
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(onCrop).toHaveBeenCalledWith({
      canvasId,
      nodeId,
      sourceMediaId: mediaId,
      rect: { x: 110, y: 0, width: 280, height: 280 },
      aspect: '1:1',
    })
  })
})
