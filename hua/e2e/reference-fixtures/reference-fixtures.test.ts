import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { VideoFiles } from '../../packages/media/media-derive/src/cache.ts'
import { videoRecipe, type VideoLimits } from '../../packages/media/media-derive/src/recipe.ts'
import {
  REF_DEFAULT_LIMITS,
  REFERENCE_SAMPLE_SPECS,
  THREE_BATCH_FAST_CUT_FRAMES_MS,
  TWO_BATCH_FAST_CUT_FRAMES_MS,
  VISUAL_REPLY_FIXTURES,
  createManagedFfmpeg,
  generateReferenceSamples,
  mergeVisualBatchReplies,
  resolveActualSampleTimeline,
  splitFrameBatches,
  type GeneratedReferenceSamples,
  type ManagedFfmpegHandle,
} from './index.ts'

const DERIVE_LIMITS: VideoLimits = {
  maxFrames: REF_DEFAULT_LIMITS.maxFrames,
  maxFrameDurationMs: REF_DEFAULT_LIMITS.maxRangeMs,
  maxFrameBytes: 32 * 1024 * 1024,
}

async function dominantRgbChannel(
  managed: ManagedFfmpegHandle,
  scratchDir: string,
  tag: string,
  pngBytes: Buffer,
): Promise<'r' | 'g' | 'b'> {
  const inFile = join(scratchDir, `${tag}.png`)
  const outFile = join(scratchDir, `${tag}.rgb`)
  await writeFile(inFile, pngBytes)
  try {
    await managed.ffmpeg.run([
      '-v', 'error', '-y',
      '-i', inFile,
      '-vf', 'scale=1:1',
      '-frames:v', '1',
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      outFile,
    ])
    const rgb = await readFile(outFile)
    assert.equal(rgb.byteLength, 3)
    const r = rgb[0]!
    const g = rgb[1]!
    const b = rgb[2]!
    if (r > g + 80 && r > b + 80) return 'r'
    if (g > r + 80 && g > b + 80) return 'g'
    if (b > r + 80 && b > g + 80) return 'b'
    throw new Error(`Unexpected neutral frame RGB pixel: r=${r}, g=${g}, b=${b}`)
  } finally {
    await rm(inFile, { force: true })
    await rm(outFile, { force: true })
  }
}

describe('REF-0 reference video timeline & visual reply fixtures', () => {
  let managed: ManagedFfmpegHandle
  let workDir = ''
  let samples: GeneratedReferenceSamples

  before(async () => {
    const baseTmp = await realpath(tmpdir())
    workDir = await mkdtemp(join(baseTmp, 'hua-ref-fixtures-test-'))
    managed = await createManagedFfmpeg({ timeoutMs: 60_000 })
    samples = await generateReferenceSamples(managed, join(workDir, 'samples'))
  })

  after(async () => {
    if (managed) await managed.dispose()
    if (workDir) await rm(workDir, { recursive: true, force: true })
  })

  it('generates single-frame, true VFR, and fast-cut 3-shot samples with exact actual PTS', () => {
    // 1. Single-frame sample
    const single = samples.singleFrame
    assert.equal(single.width, REFERENCE_SAMPLE_SPECS.singleFrame.width)
    assert.equal(single.height, REFERENCE_SAMPLE_SPECS.singleFrame.height)
    assert.equal(single.durationMs, REFERENCE_SAMPLE_SPECS.singleFrame.durationMs)
    assert.deepEqual(single.actualFramePtsMs, REFERENCE_SAMPLE_SPECS.singleFrame.expectedFramePtsMs)

    // 2. True VFR sample
    const vfr = samples.vfrTimeline
    assert.equal(vfr.width, REFERENCE_SAMPLE_SPECS.vfrTimeline.width)
    assert.equal(vfr.height, REFERENCE_SAMPLE_SPECS.vfrTimeline.height)
    assert.equal(vfr.durationMs, REFERENCE_SAMPLE_SPECS.vfrTimeline.durationMs)
    assert.deepEqual(vfr.actualFramePtsMs, REFERENCE_SAMPLE_SPECS.vfrTimeline.expectedFramePtsMs)
    assert.notEqual(vfr.avgFrameRate, vfr.rFrameRate)
    const vfrDeltas = vfr.actualFramePtsMs.slice(1).map((pts, index) => pts - vfr.actualFramePtsMs[index]!)
    assert.deepEqual(vfrDeltas, [500, 500, 500, 200, 200, 200, 200, 200, 400, 400])

    // 3. Fast-cut 3-shot sample
    const fastCut = samples.fastCutThreeShot
    assert.equal(fastCut.width, REFERENCE_SAMPLE_SPECS.fastCutThreeShot.width)
    assert.equal(fastCut.height, REFERENCE_SAMPLE_SPECS.fastCutThreeShot.height)
    assert.equal(fastCut.durationMs, REFERENCE_SAMPLE_SPECS.fastCutThreeShot.durationMs)
    assert.deepEqual(fastCut.actualFramePtsMs, REFERENCE_SAMPLE_SPECS.fastCutThreeShot.expectedFramePtsMs)
  })

  it('extracts frames through @hua/media-derive and proves shot colour boundaries and cache reuse', async () => {
    const fastCut = samples.fastCutThreeShot
    const cacheDir = join(workDir, 'derive-cache')
    await mkdir(cacheDir, { recursive: true })
    const timesMs = [1200, 2560, 4000]
    const recipe = videoRecipe({ kind: 'frames', timesMs }, fastCut.durationMs, DERIVE_LIMITS)
    const files = new VideoFiles(
      cacheDir,
      { width: fastCut.width, height: fastCut.height, durationMs: fastCut.durationMs },
      recipe,
      DERIVE_LIMITS.maxFrameBytes,
    )

    const generated = await files.generate(managed.ffmpeg, fastCut.path, AbortSignal.timeout(30_000))
    assert.equal(generated.kind, 'frames')
    assert.equal(generated.frames.length, 3)

    const channels = await Promise.all(
      generated.frames.map((frame, index) => dominantRgbChannel(managed, workDir, `shot-${index}`, frame.bytes)),
    )
    assert.deepEqual(channels, ['r', 'b', 'g'])

    const cached = await files.cached(generated.sha256, AbortSignal.timeout(10_000))
    assert.ok(cached)
    assert.equal(cached.kind, 'frames')
    assert.equal(cached.sha256, generated.sha256)
  })

  it('resolves actual displayed PTS, clamps ranges, deduplicates VFR frames, and marks single-frame/fast-cut limitations', () => {
    for (const key of ['singleFrame', 'vfrTimeline', 'fastCutThreeShot'] as const) {
      const sample = samples[key]
      for (const rangeCase of sample.spec.samplingRanges) {
        const result = resolveActualSampleTimeline(
          rangeCase.range,
          sample.durationMs,
          sample.actualFramePtsMs,
          rangeCase.maxFrames,
        )
        assert.deepEqual(result.frameMs, rangeCase.expectedSamplePtsMs, `Mismatch for ${key}/${rangeCase.name}`)
        for (const pts of result.frameMs) {
          assert.ok(pts >= rangeCase.range.startMs && pts < rangeCase.range.endMs)
        }
      }
    }

    // Single-frame clip carries no-camera-motion limitation and forms a single 1-frame batch
    const singleTimeline = resolveActualSampleTimeline(
      { startMs: 0, endMs: samples.singleFrame.durationMs },
      samples.singleFrame.durationMs,
      samples.singleFrame.actualFramePtsMs,
      8,
    )
    assert.deepEqual(singleTimeline.limitations, ['single-frame-no-camera-motion'])
    const singleBatches = splitFrameBatches(singleTimeline.frameMs, REF_DEFAULT_LIMITS.maxBatchFrames)
    assert.deepEqual(singleBatches, [{ batchIndex: 0, frameMs: [0] }])

    // Coarse sampling on fast-cut 3-shot skips the 320 ms blue shot [2400, 2720) and emits fast-cut warning
    const coarse = resolveActualSampleTimeline(
      { startMs: 0, endMs: samples.fastCutThreeShot.durationMs },
      samples.fastCutThreeShot.durationMs,
      samples.fastCutThreeShot.actualFramePtsMs,
      16,
    )
    assert.equal(coarse.frameMs.some(t => t >= 2400 && t < 2720), false)
    assert.ok(coarse.limitations.includes('fast-cut-missed-risk'))

    // Dense sampling captures the fast-cut shot and splits with 1-frame overlap
    const dense = resolveActualSampleTimeline(
      { startMs: 0, endMs: samples.fastCutThreeShot.durationMs },
      samples.fastCutThreeShot.durationMs,
      samples.fastCutThreeShot.actualFramePtsMs,
      26,
    )
    assert.equal(dense.frameMs.some(t => t >= 2400 && t < 2720), true)
    const denseBatches = splitFrameBatches(dense.frameMs, REF_DEFAULT_LIMITS.maxBatchFrames)
    assert.equal(denseBatches.length, 4)
    for (let index = 1; index < denseBatches.length; index += 1) {
      const prev = denseBatches[index - 1]!
      const curr = denseBatches[index]!
      assert.equal(curr.overlapFromPrevMs, prev.frameMs[prev.frameMs.length - 1])
      assert.equal(curr.frameMs[0], prev.frameMs[prev.frameMs.length - 1])
      assert.ok(curr.frameMs.length <= REF_DEFAULT_LIMITS.maxBatchFrames)
    }

    // Invalid ranges and invalid batch capacity fail loud
    assert.throws(() => resolveActualSampleTimeline({ startMs: 1000, endMs: 1000 }, 6000, [0, 1000], 4), RangeError)
    assert.throws(() => resolveActualSampleTimeline({ startMs: 0, endMs: 6001 }, 6000, [0, 1000], 4), RangeError)
    assert.throws(() => splitFrameBatches([0, 400, 800], 1), RangeError)
  })

  it('validates all recorded offline visual-reply fixtures against expected half-open intervals', () => {
    const actualFastCutSet = new Set(samples.fastCutThreeShot.actualFramePtsMs)
    for (const pts of [...TWO_BATCH_FAST_CUT_FRAMES_MS, ...THREE_BATCH_FAST_CUT_FRAMES_MS]) {
      assert.ok(actualFastCutSet.has(pts), `Fixture frame ${pts} ms is not an actual PTS in fastCutThreeShot`)
    }

    for (const fixture of Object.values(VISUAL_REPLY_FIXTURES)) {
      const batches = splitFrameBatches(fixture.sampledFrameMs, fixture.maxBatchFrames)
      const merged = mergeVisualBatchReplies(fixture.range, batches, fixture.replies)

      assert.deepEqual(
        merged.shots.map(shot => ({ startMs: shot.startMs, endMs: shot.endMs })),
        fixture.expectedIntervals,
        `Intervals mismatch for fixture ${fixture.name}`,
      )
      assert.deepEqual(merged.acceptedCutsMs, fixture.expectedAcceptedCutsMs, `Accepted cuts mismatch for ${fixture.name}`)
      assert.deepEqual(merged.deduplicatedCutsMs, fixture.expectedDeduplicatedCutsMs, `Dedup cuts mismatch for ${fixture.name}`)
      assert.deepEqual(
        merged.rejectedCuts.map(cut => cut.cutMs),
        fixture.expectedRejectedCutMs,
        `Rejected cuts mismatch for ${fixture.name}`,
      )
      assert.deepEqual(merged.gaps, fixture.expectedGaps, `Gaps mismatch for ${fixture.name}`)
      assert.equal(merged.canAdoptWholeRun, fixture.expectedCanAdoptWholeRun, `canAdoptWholeRun mismatch for ${fixture.name}`)

      // Every shot's assigned frameMs must satisfy half-open membership: startMs <= t < endMs
      for (const shot of merged.shots) {
        assert.ok(shot.startMs < shot.endMs)
        for (const t of shot.frameMs) {
          assert.ok(t >= shot.startMs && t < shot.endMs, `Frame ${t} outside [${shot.startMs}, ${shot.endMs})`)
        }
      }
    }

    // Cross-batch overlap cut 2400 ms belongs strictly to the later interval [2400, 2720), never [0, 2400)
    const dupFixture = VISUAL_REPLY_FIXTURES.crossBatchDuplicateCut
    const dupMerged = mergeVisualBatchReplies(
      dupFixture.range,
      splitFrameBatches(dupFixture.sampledFrameMs, dupFixture.maxBatchFrames),
      dupFixture.replies,
    )
    assert.equal(dupMerged.shots[0]!.frameMs.includes(2400), false)
    assert.equal(dupMerged.shots[1]!.frameMs.includes(2400), true)
    assert.equal(dupMerged.shots[1]!.frameMs.includes(2720), false)
    assert.equal(dupMerged.shots[2]!.frameMs.includes(2720), true)
    assert.ok(dupMerged.shots[1]!.limitations.includes('fast-cut-or-low-confidence'))

    // Bad-batch failure reasons are preserved alongside previewable intervals and explicit gaps
    const malformed = mergeVisualBatchReplies(
      VISUAL_REPLY_FIXTURES.badBatchMalformedJson.range,
      splitFrameBatches(
        VISUAL_REPLY_FIXTURES.badBatchMalformedJson.sampledFrameMs,
        VISUAL_REPLY_FIXTURES.badBatchMalformedJson.maxBatchFrames,
      ),
      VISUAL_REPLY_FIXTURES.badBatchMalformedJson.replies,
    )
    assert.equal(malformed.failedBatches[0]?.reason, 'malformed-json')

    const schemaInvalid = mergeVisualBatchReplies(
      VISUAL_REPLY_FIXTURES.badBatchSchemaInvalid.range,
      splitFrameBatches(
        VISUAL_REPLY_FIXTURES.badBatchSchemaInvalid.sampledFrameMs,
        VISUAL_REPLY_FIXTURES.badBatchSchemaInvalid.maxBatchFrames,
      ),
      VISUAL_REPLY_FIXTURES.badBatchSchemaInvalid.replies,
    )
    assert.equal(schemaInvalid.failedBatches[0]?.reason, 'schema-invalid')

    // Single-frame clip carries the no-camera-motion limitation
    const singleMerged = mergeVisualBatchReplies(
      VISUAL_REPLY_FIXTURES.singleFrameClip.range,
      splitFrameBatches(
        VISUAL_REPLY_FIXTURES.singleFrameClip.sampledFrameMs,
        VISUAL_REPLY_FIXTURES.singleFrameClip.maxBatchFrames,
      ),
      VISUAL_REPLY_FIXTURES.singleFrameClip.replies,
    )
    assert.ok(singleMerged.shots[0]!.limitations.includes('single-frame-no-camera-motion'))
  })
})
