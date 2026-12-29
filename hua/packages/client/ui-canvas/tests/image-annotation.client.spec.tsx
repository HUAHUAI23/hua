// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { newCanvasId, newMediaObjectId, newNodeId } from '@hua/ids'
import { afterEach, expect, it, vi } from 'vitest'
import type { CanvasNodeReferenceRequest } from '../src/client/sync.ts'
import { ImageAnnotationDialog } from '../src/client/image-annotation-dialog.tsx'

afterEach(cleanup)

it('从原图继续编辑，交接失败后可重试且不重复保存', async () => {
  const canvasId = newCanvasId()
  const nodeId = newNodeId()
  const original = newMediaObjectId()
  const marked = newMediaObjectId()
  const mediaId = newMediaObjectId()
  const mark = { kind: 'text' as const, text: '换色', size: 2, color: '#ef3038' as const, points: [{ x: 0.2, y: 0.2 }] }
  const onSave = vi.fn(async () => ({
    canvasId, nodeId, sourceNodeId: nodeId, sourceMediaId: original, mediaId, seq: 2, versionNumber: 3, visionModels: [],
    width: 600, height: 400, rect: { x: 0, y: 0, width: 600, height: 400 },
  }))
  const onReference = vi.fn<(request: CanvasNodeReferenceRequest) => Promise<{ ok: boolean }>>().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true })
  const onClose = vi.fn()
  render(<ImageAnnotationDialog canvasId={canvasId} target={{ nodeId, title: '测试图', mediaId: marked,
    annotation: { original, marks: [mark] } }} urlFor={id => '/' + id} t={key => key}
    onSave={onSave} onReference={onReference} onClose={onClose} />)
  const image = screen.getByAltText('测试图')
  expect(image.getAttribute('src')).toBe('/' + original)
  Object.defineProperties(image, { naturalWidth: { value: 600 }, naturalHeight: { value: 400 } })
  fireEvent.load(image)
  const canvas = screen.getByLabelText('markCanvas')
  fireEvent.keyDown(canvas, { key: 'Enter' })
  fireEvent.change(screen.getByLabelText('markContent'), { target: { value: '换成蓝天' } })
  fireEvent.click(screen.getByLabelText('markHandoff'))
  fireEvent.click(screen.getByText('markSave'))
  fireEvent.click(await screen.findByText('markRetry'))
  await waitFor(() => { expect(onClose).toHaveBeenCalledOnce() })
  expect(onSave).toHaveBeenCalledOnce()
  expect(onSave).toHaveBeenCalledWith({ canvasId, nodeId, sourceMediaId: marked, marks: [{ ...mark, text: '换成蓝天' }] })
  expect(onReference).toHaveBeenCalledTimes(2)
  const request = onReference.mock.calls[0]?.[0]
  expect(request?.nodes.map(node => node.reference?.ref)).toEqual([
    '@[markBase](media:' + original + ')', '@[markGuide](media:' + mediaId + ')',
  ])
  expect(request?.annotation).toEqual({ prompt: 'markPrompt\n换成蓝天', warning: 'markNoVision', visionModels: [] })
})
