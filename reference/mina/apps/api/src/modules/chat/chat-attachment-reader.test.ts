/** 验证节点视频上下文的大小限制与失败降级。 */
import { describe, expect, test } from 'bun:test'

import {
  ChatAttachmentReader,
  MAX_NODE_FORM_VIDEO_BYTES,
} from './chat-attachment-reader'
import type { ModelImage } from './model-image'
import { pdf, docx } from '../../test/builders/document-attachments'

describe('shared document extraction in model input', () => {
  test('converts PDF, Word and Markdown to complete text instead of raw files or metadata', async () => {
    const bodies: Record<string, Uint8Array> = {
      pdf: pdf('PDF reference'), docx: await docx(), md: new TextEncoder().encode('# Notes\n' + 'A'.repeat(45_000)),
    }
    const reader = new ChatAttachmentReader({ readBody: async (_account, id) => bodies[id]! })
    const content = await reader.toUserContent('owner', [
      { type: 'file', mediaObjectId: 'pdf', name: 'reference.pdf', mimeType: 'application/pdf' },
      { type: 'file', mediaObjectId: 'docx', name: 'reference.docx', mimeType: 'application/octet-stream' },
      { type: 'file', mediaObjectId: 'md', name: 'notes.md', mimeType: 'text/markdown' },
    ])
    expect(content).toEqual([
      { type: 'text', text: '[Attached file: reference.pdf]\nPDF reference' },
      { type: 'text', text: '[Attached file: reference.docx]\nFirst paragraph\nSecond paragraph' },
      { type: 'text', text: '[Attached file: notes.md]\n# Notes\n' + 'A'.repeat(45_000) },
    ])
  })

  test('uses the stored extraction on retry and rejects excessive combined text', async () => {
    const reader = new ChatAttachmentReader({ readBody: async () => { throw new Error('Unexpected storage read') } })
    const part = { type: 'file' as const, mediaObjectId: 'doc', name: 'notes.doc', extracted: { text: 'Original document text' } }
    expect(await reader.toUserContent('owner', [part])).toBe('[Attached file: notes.doc]\nOriginal document text')
    await expect(reader.toUserContent('owner', [1, 2].map(id => ({ ...part, mediaObjectId: String(id), extracted: { text: 'A'.repeat(110_000) } }))))
      .rejects.toMatchObject({ code: 'ATTACHMENT_TOTAL_TEXT_LIMIT' })
  })

  test('reports scan and corrupt Word errors rather than sending metadata', async () => {
    const reader = new ChatAttachmentReader({ readBody: async (_account, id) => id === 'pdf' ? pdf('') : new TextEncoder().encode('invalid') })
    await expect(reader.toUserContent('owner', [{ type: 'file', mediaObjectId: 'pdf', name: 'scan.pdf' }])).rejects.toMatchObject({ code: 'ATTACHMENT_OCR_REQUIRED' })
    await expect(reader.toUserContent('owner', [{ type: 'file', mediaObjectId: 'doc', name: 'bad.doc' }])).rejects.toMatchObject({ code: 'ATTACHMENT_PARSE_FAILED' })
  })
})

describe('ChatAttachmentReader node-form video context', () => {
  test('interleaves an explicit source label immediately before every image', async () => {
    const reader = new ChatAttachmentReader({
      readBody: async (_accountId, mediaObjectId) => new TextEncoder().encode(mediaObjectId),
    })

    const content = await reader.labeledImagesToUserContent('account_1', [
      { label: '当前节点实际输出视频 · 首帧（first_frame）', mediaObjectId: 'media_first' },
      { label: '上游节点 node_2 · 视频画面 · 尾帧（last_frame）', mediaObjectId: 'media_last' },
    ], 'zh-Hans')

    expect(content.map((part) => part.type)).toEqual(['text', 'file', 'text', 'file'])
    expect(content[0]).toEqual(expect.objectContaining({
      text: expect.stringContaining('当前节点实际输出视频 · 首帧（first_frame）'),
      type: 'text',
    }))
    expect(content[2]).toEqual(expect.objectContaining({
      text: expect.stringContaining('上游节点 node_2 · 视频画面 · 尾帧（last_frame）'),
      type: 'text',
    }))
  })

  test('labels each extracted video still as a numbered representative frame', async () => {
    const reader = new ChatAttachmentReader({
      readBody: async () => new Uint8Array([1, 2, 3]),
    }, {
      videoFrameExtractor: async (_body, options) => {
        expect(options).toEqual({ intervalSeconds: 2, maxFrames: 4 })
        return [
          { data: new Uint8Array([4]), timestampSeconds: 0 },
          { data: new Uint8Array([5]), timestampSeconds: 2.033 },
        ]
      },
    })

    const content = await reader.videoFramesToUserContent('account_1', [{
      label: '当前节点输入视频的临时代表帧',
      mediaObjectId: 'media_video',
      mimeType: 'video/mp4',
    }], 'zh-Hans', { intervalSeconds: 2, maxFrames: 4 })

    expect(content.map((part) => part.type)).toEqual(['text', 'file', 'text', 'file'])
    expect(content[0]).toEqual(expect.objectContaining({
      text: expect.stringContaining('代表帧 1/2'),
      type: 'text',
    }))
    expect(content[2]).toEqual(expect.objectContaining({
      text: expect.stringContaining('t=2.033s · 代表帧 2/2'),
      type: 'text',
    }))
  })

  test('caches repeated extraction per account, media, interval, and budget', async () => {
    let extractions = 0
    let reads = 0
    const reader = new ChatAttachmentReader({
      readBody: async () => {
        reads += 1
        return new Uint8Array([1, 2, 3])
      },
    }, {
      now: () => 1_000,
      videoFrameExtractor: async () => {
        extractions += 1
        return [{ data: new Uint8Array([4]), timestampSeconds: 0 }]
      },
    })
    const video = [{ label: 'input video', mediaObjectId: 'media_video' }]

    await reader.videoFramesToUserContent('account_1', video, 'en', { intervalSeconds: 2, maxFrames: 3 })
    await reader.videoFramesToUserContent('account_1', video, 'en', { intervalSeconds: 2, maxFrames: 3 })
    await reader.videoFramesToUserContent('account_1', video, 'en', { intervalSeconds: 3, maxFrames: 3 })
    await reader.videoFramesToUserContent('account_1', video, 'en', { intervalSeconds: 2, maxFrames: 2 })
    await reader.videoFramesToUserContent('account_2', video, 'en', { intervalSeconds: 2, maxFrames: 3 })

    expect(extractions).toBe(4)
    expect(reads).toBe(4)
  })

  test('omits oversized videos without reading object storage', async () => {
    let reads = 0
    const reader = new ChatAttachmentReader({
      readBody: async () => {
        reads += 1
        return new Uint8Array()
      },
    })

    const content = await reader.videoFramesToUserContent('account_1', [{
      byteSize: MAX_NODE_FORM_VIDEO_BYTES + 1,
      label: 'oversized input video',
      mediaObjectId: 'media_large_video',
      mimeType: 'video/mp4',
    }], 'en')

    expect(reads).toBe(0)
    expect(content).toEqual([expect.objectContaining({
      text: expect.stringContaining('video omitted from visual context'),
      type: 'text',
    })])
  })

  test('degrades an unreadable video to metadata instead of failing the AI turn', async () => {
    const reader = new ChatAttachmentReader({
      readBody: async () => { throw new Error('storage unavailable') },
    })

    const content = await reader.videoFramesToUserContent('account_1', [{
      label: 'unreadable input video',
      mediaObjectId: 'media_unreadable_video',
      mimeType: 'video/mp4',
    }], 'en')

    expect(content).toEqual([expect.objectContaining({
      text: expect.stringContaining('video representative frames unavailable'),
      type: 'text',
    })])
  })
})

describe('ChatAttachmentReader oversized images', () => {
  const photo = (bytes: number) => new Uint8Array(bytes).fill(9)

  test('shrinks a photo that is too large to inline instead of dropping it to text', async () => {
    const resized: number[] = []
    const reader = new ChatAttachmentReader({
      readBody: async () => photo(12 * 1024 * 1024),
    }, {
      imageResizer: async (image) => {
        resized.push(image.data.byteLength)
        return { data: photo(900 * 1024), mediaType: 'image/jpeg' }
      },
    })

    const content = await reader.toUserContent('account_1', [
      { type: 'text', text: '这是什么？' },
      { type: 'image', mediaObjectId: 'media_photo', mimeType: 'image/png', byteSize: 12 * 1024 * 1024 },
    ])

    expect(resized).toEqual([12 * 1024 * 1024])
    expect(Array.isArray(content) ? content[1] : undefined).toEqual(expect.objectContaining({
      mediaType: 'image/jpeg',
      type: 'file',
    }))
  })

  test('sends a small image untouched', async () => {
    let resizeCalls = 0
    const reader = new ChatAttachmentReader({
      readBody: async () => photo(300 * 1024),
    }, {
      imageResizer: async (image) => { resizeCalls += 1; return image },
    })

    const content = await reader.toUserContent('account_1', [
      { type: 'image', mediaObjectId: 'media_small', mimeType: 'image/png', byteSize: 300 * 1024 },
    ])

    expect(resizeCalls).toBe(0)
    expect(Array.isArray(content) ? content[0] : content).toEqual(expect.objectContaining({
      mediaType: 'image/png',
      type: 'file',
    }))
  })

  test('falls back to the metadata line when the image cannot be made to fit', async () => {
    const reader = new ChatAttachmentReader({
      readBody: async () => photo(20 * 1024 * 1024),
    }, {
      imageResizer: async () => { throw new Error('ffmpeg unavailable') },
    })

    const content = await reader.toUserContent('account_1', [
      { type: 'image', mediaObjectId: 'media_huge', mimeType: 'image/png', byteSize: 20 * 1024 * 1024 },
    ])

    expect(typeof content === 'string' ? content : '').toContain('Attached image: media_huge')
  })

  test('treats an image attached as a file the same way', async () => {
    const reader = new ChatAttachmentReader({
      readBody: async () => photo(12 * 1024 * 1024),
    }, {
      imageResizer: async () => ({ data: photo(700 * 1024), mediaType: 'image/jpeg' }),
    })

    const content = await reader.toUserContent('account_1', [
      { type: 'file', mediaObjectId: 'media_file', name: 'shot.png', mimeType: 'image/png', byteSize: 12 * 1024 * 1024 },
    ])

    expect(Array.isArray(content) ? content[0] : content).toEqual(expect.objectContaining({
      filename: 'shot.png',
      mediaType: 'image/jpeg',
      type: 'file',
    }))
  })
})

describe('ChatAttachmentReader turn image budget', () => {
  const photo = (bytes: number) => new Uint8Array(bytes).fill(9)
  // Stands in for a resizer whose output falls with the long edge it is given.
  const stepResizer = (longEdges: number[]) => async (_image: ModelImage, longEdge: number) => {
    longEdges.push(longEdge)
    return { data: photo(longEdge === 2048 ? 3 * 1024 * 1024 : 400 * 1024), mediaType: 'image/jpeg' }
  }
  const imageParts = (count: number) => Array.from({ length: count }, (_, index) => ({
    byteSize: 6 * 1024 * 1024,
    mediaObjectId: `media_${index}`,
    mimeType: 'image/jpeg',
    type: 'image' as const,
  }))

  test('one image keeps the full per-part ceiling', async () => {
    const longEdges: number[] = []
    const reader = new ChatAttachmentReader({
      readBody: async () => photo(6 * 1024 * 1024),
    }, { imageResizer: stepResizer(longEdges) })

    const content = await reader.toUserContent('account_1', imageParts(1))

    expect(longEdges).toEqual([2048])
    expect(Array.isArray(content) ? content[0] : content)
      .toEqual(expect.objectContaining({ type: 'file' }))
  })

  test('a burst of photos shrinks further so the turn still fits', async () => {
    const longEdges: number[] = []
    const reader = new ChatAttachmentReader({
      readBody: async () => photo(6 * 1024 * 1024),
    }, { imageResizer: stepResizer(longEdges) })

    const content = await reader.toUserContent('account_1', imageParts(20))
    const sent = Array.isArray(content) ? content : []

    expect(sent).toHaveLength(20)
    // 16 MB shared by 20 images leaves 800 KB each: the 2048 pass overshoots it.
    expect(longEdges.filter((edge) => edge === 1024)).toHaveLength(20)
    const inlined = sent.reduce((total, part) => total + (part.type === 'file' && part.data instanceof Uint8Array ? part.data.byteLength : 0), 0)
    expect(inlined).toBeLessThanOrEqual(16 * 1024 * 1024)
  })
})
