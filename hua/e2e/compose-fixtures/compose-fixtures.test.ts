import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { newMediaObjectId } from '@hua/ids'
import { checkComposeCapabilities } from '@hua/ffmpeg'
import {
  DISSOLVE_8S_CHECKPOINTS,
  HETEROGENEOUS_SAMPLE_SPECS,
  buildAssDocument,
  buildCanonicalDissolve8sEdl,
  createManagedFfmpeg,
  escapeAssText,
  generateDissolve8sFixture,
  generateHeterogeneousSamples,
  probeFixtureMedia,
  sampleFrameMetrics,
  verifyDissolve8sCheckpoints,
  type GeneratedHeterogeneousSamples,
  type HeterogeneousSampleKey,
  type ManagedFfmpegHandle,
} from './index.ts'

describe('CMP-0 offline heterogeneous compose fixtures & probe checkpoints', () => {
  let managed: ManagedFfmpegHandle
  let workDir: string
  let samples: GeneratedHeterogeneousSamples

  before(async () => {
    managed = await createManagedFfmpeg({ timeoutMs: 60_000 })
    workDir = await mkdtemp(join(await realpath(tmpdir()), 'hua-cmp0-test-'))
    samples = await generateHeterogeneousSamples(managed, join(workDir, 'samples-a'), AbortSignal.timeout(60_000))
  })

  after(async () => {
    await rm(workDir, { recursive: true, force: true })
    await managed?.dispose()
  })

  it('passes managed @hua/ffmpeg compose capability probe with dissolve and pinned Chinese captions', async () => {
    await checkComposeCapabilities(managed.ffmpeg, { dissolve: true, captions: true }, AbortSignal.timeout(30_000))
  })

  it('validates canonical 5s + 4s dissolve 1s (= 8s) EDL and escapes ASS subtitle directives', () => {
    const edl = buildCanonicalDissolve8sEdl({
      clipA: newMediaObjectId(),
      clipB: newMediaObjectId(),
      bgm: newMediaObjectId(),
    })
    assert.equal(edl.clips.length, 2)
    assert.equal(edl.clips[0]?.dissolveMs, 1000)
    assert.equal(edl.clips[1]?.dissolveMs, 0)
    assert.equal(edl.tracks.length, 1)
    assert.equal(edl.captions.length, 2)
    assert.deepEqual(edl.output, { size: '1920x1080', fps: 30, format: 'mp4' })

    assert.equal(escapeAssText('镜头二：{特殊}&转义\\100%\n第二行'), '镜头二：\\{特殊\\}&转义\\\\100%\\N第二行')
    const ass = buildAssDocument(edl.captions, { width: 1920, height: 1080 })
    assert.ok(ass.includes('Noto Sans CJK SC'))
    assert.ok(ass.includes('镜头一：雨夜老港口\\N第二行字幕'))
    assert.ok(ass.includes('镜头二：\\{特殊\\}&转义 100%'))
  })

  it('reproducibly generates probeable heterogeneous samples (24/25/30 fps, landscape/portrait, silent, CJK, BGM)', async () => {
    const signal = AbortSignal.timeout(60_000)
    const samplesB = await generateHeterogeneousSamples(managed, join(workDir, 'samples-b'), signal)

    for (const key of Object.keys(HETEROGENEOUS_SAMPLE_SPECS) as HeterogeneousSampleKey[]) {
      const spec = HETEROGENEOUS_SAMPLE_SPECS[key]
      const probeA = await probeFixtureMedia(managed.ffmpeg, samples[key], spec.mime, signal)
      const probeB = await probeFixtureMedia(managed.ffmpeg, samplesB[key], spec.mime, signal)

      assert.equal(probeA.mediaMetadata.mime, spec.mime, `${key}: mime`)
      assert.equal(probeA.mediaMetadata.width, spec.width, `${key}: width`)
      assert.equal(probeA.mediaMetadata.height, spec.height, `${key}: height`)
      assert.equal(probeA.mediaMetadata.fps, spec.fps, `${key}: fps`)
      assert.equal(probeA.mediaMetadata.hasAudio, spec.hasAudio, `${key}: hasAudio`)
      assert.equal(probeA.videoCodec, spec.videoCodec, `${key}: videoCodec`)
      assert.equal(probeA.audioCodec, spec.audioCodec, `${key}: audioCodec`)
      assert.ok(
        probeA.mediaMetadata.durationMs !== null && Math.abs(probeA.mediaMetadata.durationMs - spec.durationMs) <= 60,
        `${key}: expected duration ~${spec.durationMs}ms, got ${String(probeA.mediaMetadata.durationMs)}ms`,
      )

      // Reproducibility: second independent generation matches metadata identically.
      assert.deepEqual(probeB.mediaMetadata, probeA.mediaMetadata, `${key}: reproducible metadata`)
      assert.equal(probeB.videoCodec, probeA.videoCodec, `${key}: reproducible videoCodec`)
      assert.equal(probeB.audioCodec, probeA.audioCodec, `${key}: reproducible audioCodec`)

      if (spec.width !== null && spec.height !== null) {
        const frameA = await sampleFrameMetrics(managed.ffmpeg, samples[key], 500, spec.width, spec.height, workDir, signal)
        const frameB = await sampleFrameMetrics(managed.ffmpeg, samplesB[key], 500, spec.width, spec.height, workDir, signal)
        assert.equal(frameB.sha256, frameA.sha256, `${key}: reproducible decoded frame hash`)
      }
    }

    // Verify CJK sample actually renders visible glyphs compared to a blank background of the same color.
    const blankPath = join(workDir, 'blank-slate.mp4')
    await managed.ffmpeg.run([
      '-y',
      '-f', 'lavfi', '-i', 'color=c=0x182028:s=640x360:r=30:d=1',
      '-map', '0:v:0', '-an', '-c:v', 'h264', '-pix_fmt', 'yuv420p', '-f', 'mp4', blankPath,
    ], { signal })
    const blankFrame = await sampleFrameMetrics(managed.ffmpeg, blankPath, 500, 640, 360, workDir, signal)
    const cjkFrame = await sampleFrameMetrics(managed.ffmpeg, samples.landscape30fpsCjk, 500, 640, 360, workDir, signal)
    assert.notEqual(cjkFrame.subtitleBandSha256, blankFrame.subtitleBandSha256, 'CJK sample must render visible glyphs')
  })

  it('verifies fixed 5s + 4s dissolve 1s (= 8s) frame, audio, and subtitle checkpoints and rejects mismatched clips', async () => {
    const signal = AbortSignal.timeout(60_000)
    const composedPath = await generateDissolve8sFixture(managed, samples, join(workDir, 'composed'), signal)
    const report = await verifyDissolve8sCheckpoints(managed.ffmpeg, composedPath, workDir, signal)

    assert.equal(report.probed.mediaMetadata.width, DISSOLVE_8S_CHECKPOINTS.container.width)
    assert.equal(report.probed.mediaMetadata.height, DISSOLVE_8S_CHECKPOINTS.container.height)
    assert.equal(report.probed.mediaMetadata.fps, DISSOLVE_8S_CHECKPOINTS.container.fps)
    assert.ok(report.audioRms.clipAOriginal > report.audioRms.dissolveCrossfade)
    assert.ok(report.audioRms.dissolveCrossfade > report.audioRms.clipBSilent)
    assert.ok(report.audioRms.bgmMixed > report.audioRms.clipBSilent)

    // Negative check: a raw 5s source clip must fail the 8s dissolve checkpoint verifier.
    await assert.rejects(
      () => verifyDissolve8sCheckpoints(managed.ffmpeg, samples.landscape24fpsAudio, workDir, signal),
    )
  })
})
