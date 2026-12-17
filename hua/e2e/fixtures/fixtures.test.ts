import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { describe, it } from 'node:test'
import { edge, selectTail, tailStartMs } from '../../packages/media/media-derive/src/tail.ts'
import {
  MOCK_PNG_BASE64,
  SAMPLE_SHOT_METADATA,
  SAMPLE_SHOT_MP4_PATH,
  THREE_SHOT_PROMPTS,
  createThreeShotLlmServer,
  getMockPngBuffer,
  loadSampleShotMp4,
  resolveThreeShotReply,
  startAsyncProviderReplay,
  type ScriptedMessageBlock,
} from './index.ts'

describe('M2 three-shot offline media fixtures', () => {
  it('provides a valid H.264 MP4 sample whose tail frame is non-blank for media-derive', async () => {
    const mp4 = await loadSampleShotMp4()
    assert.ok(mp4.byteLength > 1000)

    const probeRaw = execFileSync('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'format=duration,start_time:stream=codec_name,width,height,duration,start_time',
      '-of', 'json',
      SAMPLE_SHOT_MP4_PATH,
    ], { encoding: 'utf8' })
    const probe = JSON.parse(probeRaw) as {
      format: { duration: string; start_time: string }
      streams: Array<{ codec_name: string; width: number; height: number; duration: string }>
    }

    assert.equal(probe.streams[0]?.codec_name, SAMPLE_SHOT_METADATA.codec)
    assert.equal(probe.streams[0]?.width, SAMPLE_SHOT_METADATA.width)
    assert.equal(probe.streams[0]?.height, SAMPLE_SHOT_METADATA.height)

    const startMs = tailStartMs(probe, Math.round(Number(probe.format.duration) * 1000))
    assert.equal(startMs, 1000)

    const samples = execFileSync('ffmpeg', [
      '-v', 'error',
      '-ss', (startMs / 1000).toFixed(3),
      '-i', SAMPLE_SHOT_MP4_PATH,
      '-vf', `scale=${edge}:${edge},format=gray`,
      '-f', 'rawvideo',
      'pipe:1',
    ])
    const selected = selectTail(samples)
    assert.equal(selected.tailEndsFlat, false)
    assert.ok(selected.index >= 0)
  })

  it('provides distinct valid PNG buffers for each fixture slot', () => {
    const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    const uniquePayloads = new Set<string>()
    for (const slot of Object.keys(MOCK_PNG_BASE64) as Array<keyof typeof MOCK_PNG_BASE64>) {
      const buf = getMockPngBuffer(slot)
      assert.equal(buf.subarray(0, 8).equals(pngSignature), true)
      uniquePayloads.add(buf.toString('hex'))
    }
    assert.equal(uniquePayloads.size, Object.keys(MOCK_PNG_BASE64).length)
  })
})

describe('M2 offline BYOK async provider replay', () => {
  it('replays auth, async image/video lifecycle, cancellation, receipt lookup, and MP4 Range downloads', async () => {
    const apiKey = 'test-byok-key'
    const pollGate = Promise.withResolvers<void>()
    let gatedOnce = false

    const server = await startAsyncProviderReplay(apiKey, {
      videoPollsBeforeSuccess: 2,
      beforeVideoPoll: async (_taskId, attempt) => {
        if (attempt === 1 && !gatedOnce) {
          gatedOnce = true
          await pollGate.promise
        }
      },
    })

    try {
      const unauth = await fetch(`${server.imageBaseUrl}/images/generations`, { method: 'POST', body: '{}' })
      assert.equal(unauth.status, 401)

      const imgRes = await fetch(`${server.imageBaseUrl}/images/generations`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'x-hua-submission-token': 'img-tok-1',
        },
        body: JSON.stringify({ model: 'gpt-image-1', prompt: '林岚' }),
      })
      assert.equal(imgRes.status, 200)
      const imgJson = await imgRes.json() as { data: Array<{ b64_json: string }> }
      assert.equal(imgJson.data[0]?.b64_json, MOCK_PNG_BASE64.character)
      assert.equal(server.imageRequests.length, 1)

      const imgReceipt = await fetch(`${server.imageBaseUrl}/images/generations/receipt/img-tok-1`, {
        headers: { authorization: `Bearer ${apiKey}` },
      })
      assert.equal(imgReceipt.status, 200)

      const vidSubmit = await fetch(`${server.videoBaseUrl}/contents/generations/tasks`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'x-hua-submission-token': 'vid-tok-1',
        },
        body: JSON.stringify({ model: 'doubao-seedance-2-0-260128', duration: 5, return_last_frame: true }),
      })
      assert.equal(vidSubmit.status, 200)
      const { id: taskId } = await vidSubmit.json() as { id: string }
      assert.equal(taskId, 'cgt-e2e-001')

      const dupSubmit = await fetch(`${server.videoBaseUrl}/contents/generations/tasks`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'x-hua-submission-token': 'vid-tok-1',
        },
        body: JSON.stringify({ model: 'doubao-seedance-2-0-260128', duration: 5, return_last_frame: true }),
      })
      assert.deepEqual(await dupSubmit.json(), { id: taskId })
      assert.equal(server.videoRequests.length, 1)

      const poll1 = await fetch(`${server.videoBaseUrl}/contents/generations/tasks/${taskId}`, {
        headers: { authorization: `Bearer ${apiKey}` },
      })
      assert.deepEqual(await poll1.json(), { id: taskId, status: 'queued' })

      const poll2Promise = fetch(`${server.videoBaseUrl}/contents/generations/tasks/${taskId}`, {
        headers: { authorization: `Bearer ${apiKey}` },
      })
      pollGate.resolve()
      const poll2 = await poll2Promise
      assert.deepEqual(await poll2.json(), { id: taskId, status: 'running' })

      const poll3 = await fetch(`${server.videoBaseUrl}/contents/generations/tasks/${taskId}`, {
        headers: { authorization: `Bearer ${apiKey}` },
      })
      const poll3Json = await poll3.json() as {
        status: string
        content: { video_url: string; last_frame_url: string }
      }
      assert.equal(poll3Json.status, 'succeeded')

      const rangeRes = await fetch(poll3Json.content.video_url, { headers: { range: 'bytes=0-15' } })
      assert.equal(rangeRes.status, 206)
      assert.equal((await rangeRes.arrayBuffer()).byteLength, 16)

      const frameRes = await fetch(poll3Json.content.last_frame_url)
      assert.equal(frameRes.status, 200)
      assert.equal(frameRes.headers.get('content-type'), 'image/png')

      const vidReceipt = await fetch(`${server.videoBaseUrl}/contents/generations/tasks/receipt/vid-tok-1`, {
        headers: { authorization: `Bearer ${apiKey}` },
      })
      assert.equal((await vidReceipt.json() as { status: string }).status, 'succeeded')

      const vid2 = await fetch(`${server.videoBaseUrl}/contents/generations/tasks`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'doubao-seedance-2-0-260128' }),
      })
      const { id: taskId2 } = await vid2.json() as { id: string }
      const delRes = await fetch(`${server.videoBaseUrl}/contents/generations/tasks/${taskId2}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${apiKey}` },
      })
      assert.equal(delRes.status, 204)
      const cancelledRes = await fetch(`${server.videoBaseUrl}/contents/generations/tasks/${taskId2}`, {
        headers: { authorization: `Bearer ${apiKey}` },
      })
      assert.deepEqual(await cancelledRes.json(), { id: taskId2, status: 'cancelled' })
    } finally {
      await server.close()
    }
  })
})

describe('M2 scripted three-shot LLM server', () => {
  it('handles SSE framing, auth, asset extraction, approval rejection recovery, storyboard, shots, and version awareness', async () => {
    const apiKey = 'test-llm-key'
    const llm = await createThreeShotLlmServer({ apiKey })
    try {
      const forbidden = await fetch(`${llm.baseURL}/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'wrong-key', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'mock', messages: [] }),
      })
      assert.equal(forbidden.status, 403)

      const sseRes = await fetch(`${llm.baseURL}/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'mock-model',
          messages: [{ role: 'user', content: THREE_SHOT_PROMPTS.extractAssets }],
        }),
      })
      assert.equal(sseRes.status, 200)
      const sseText = await sseRes.text()
      assert.ok(sseText.includes('event: message_start'))
      assert.ok(sseText.includes('"name":"asset_upsert"'))
      assert.ok(sseText.includes('event: message_stop'))
    } finally {
      await llm.close()
    }

    const rejectedHistory: ScriptedMessageBlock[] = [
      { type: 'text', text: THREE_SHOT_PROMPTS.extractAssets },
      { type: 'tool_use', name: 'asset_upsert' },
      { type: 'tool_use', name: 'asset_upsert' },
      { type: 'tool_use', name: 'canvas_add_nodes' },
      { type: 'tool_result', content: '11111111-1111-7111-8111-111111111111 [image_generation]\n22222222-2222-7222-8222-222222222222 [image_generation]' },
      { type: 'tool_use', name: 'generate_image' },
      { type: 'tool_result', is_error: true, content: 'Rejected by user' },
    ]
    const rejectedReply = resolveThreeShotReply(rejectedHistory)
    assert.equal(typeof rejectedReply, 'string')
    assert.ok(typeof rejectedReply === 'string' && rejectedReply.includes('已收到拒绝审批'))

    const confirmedHistory: ScriptedMessageBlock[] = [
      ...rejectedHistory,
      { type: 'text', text: THREE_SHOT_PROMPTS.confirmAssetImages },
    ]
    assert.deepEqual(resolveThreeShotReply(confirmedHistory), {
      name: 'generate_image',
      input: { nodeId: '11111111-1111-7111-8111-111111111111' },
    })

    const storyboardReply = resolveThreeShotReply([{ type: 'text', text: THREE_SHOT_PROMPTS.writeStoryboard }])
    assert.equal(typeof storyboardReply, 'object')
    assert.equal((storyboardReply as { name: string }).name, 'doc_create')

    const versionAwareReply = resolveThreeShotReply([
      { type: 'text', text: 'Changed node 22222222-2222-7222-8222-222222222222 field selectedOutput.' },
      { type: 'text', text: THREE_SHOT_PROMPTS.verifyShot2Version },
    ])
    assert.ok(typeof versionAwareReply === 'string' && versionAwareReply.includes('已感知到第 2 镜'))
  })
})
