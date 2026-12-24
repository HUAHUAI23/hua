import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Ffmpeg } from '@hua/ffmpeg'
import type { VideoRecipe, VideoSource } from './recipe.ts'
import { edge, maxTailFrames, selectTail, tailStartMs } from './tail.ts'

/** Longest opening searched for a poster, so a long dark video cannot use up the derivation deadline. */
const posterSearchSeconds = 60

/** Presentation time of the frame with the highest mean luma, or undefined without any frame. */
function brightest(metadata: string) {
  let found: { pts: string; mean: number } | undefined
  for (const [, pts, mean] of metadata.matchAll(/^frame:\s*\d+\s+pts:\s*(-?\d+)\s.*\n\S*YAVG=([\d.]+)$/gm)) {
    if (pts !== undefined && (!found || Number(mean) > found.mean)) found = { pts, mean: Number(mean) }
  }
  return found?.pts
}

/** Decode only local video streams. The two tail passes use identical seek and frame numbering. */
export async function render(ffmpeg: Pick<Ffmpeg, 'run' | 'probe'>, path: string, source: VideoSource, recipe: VideoRecipe,
  staging: string, signal: AbortSignal, inspect: (name: string) => Promise<void>) {
  async function decode(startMs: number, output: string[], input: string[] = []) {
    signal.throwIfAborted()
    const text = await ffmpeg.run([
      '-v', 'error', '-xerror', '-protocol_whitelist', 'file', '-ss', (startMs / 1000).toFixed(3),
      ...(recipe.kind === 'frames' ? ['-noaccurate_seek'] : []), '-noautorotate', ...input, '-i', path, '-map', '0:V:0', '-an', '-sn', '-dn', '-fps_mode', 'passthrough', ...output,
    ], { signal })
    signal.throwIfAborted()
    return text
  }

  async function png(name: string, timeMs: number, filter: string[] = []) {
    await decode(timeMs, [...filter, '-frames:v', '1', '-c:v', 'png', '-f', 'image2', '-update', '1', join(staging, name)])
    await inspect(name)
  }

  switch (recipe.kind) {
    case 'poster': {
      const luma = 'metadata=mode=print:key=lavfi.signalstats.YAVG:file=-'
      const search = ['-t', String(posterSearchSeconds)]
      // Only GPL builds of FFmpeg contain blackframe, so mark pixels with luma 28 or higher as 255 and measure their
      // mean: above 2.55, more than 1% of the frame is not black. The last pass decodes that frame as an 8-bit PNG.
      const found = await decode(0, [
        '-vf', String.raw`format=yuv420p,lutyuv=y=if(lt(val\,28)\,0\,255),signalstats,`
          + 'metadata=mode=select:key=lavfi.signalstats.YAVG:value=2.55:function=greater,' + luma,
        '-frames:v', '1', '-f', 'null', '-',
      ], search)
      // A dark opening still has a cover: its brightest frame among two samples per second.
      const pts = brightest(found) ?? brightest(await decode(0, [
        '-vf', String.raw`select=isnan(prev_selected_t)+gte(t-prev_selected_t\,0.5),format=yuv420p,signalstats,` + luma,
        '-f', 'null', '-',
      ], search))
      if (pts === undefined) throw new Error('Missing video frame')
      await png('0.png', 0, ['-vf', `select=eq(pts\\,${pts}),format=rgb24`])
      break
    }
    case 'tail_frame': {
      const startMs = tailStartMs(await ffmpeg.probe(path, signal, 'V:0'), source.durationMs)
      const samples = join(staging, 'tail.gray')
      await decode(startMs, [
        '-t', '1', '-vf', 'scale=' + String(edge) + ':' + String(edge) + ':out_range=full,format=gray',
        '-frames:v', String(maxTailFrames + 1), '-f', 'rawvideo', samples,
      ])
      const { index, tailEndsFlat } = selectTail(await readFile(samples, { signal }))
      await rm(samples)
      await png(tailEndsFlat ? 'flat.png' : '0.png', startMs, ['-vf', 'select=eq(n\\,' + String(index) + ')'])
      break
    }
    case 'frames':
      // Keep decoder preroll so time zero after seeking still has the frame displayed at the
      // requested millisecond, including the gap between the last PTS and the end of the video.
      for (const [index, timeMs] of recipe.timesMs.entries()) {
        await png(String(index) + '.png', timeMs, ['-vf', 'settb=AVTB,fps=fps=1000:start_time=0:round=up'])
      }
      break
  }
}
