import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Ffmpeg } from '@hua/ffmpeg'
import type { VideoRecipe, VideoSource } from './recipe.ts'
import { edge, maxTailFrames, selectTail } from './tail.ts'

/** Decode only local video streams. The two tail passes use identical seek and frame numbering. */
export async function render(run: Ffmpeg['run'], path: string, source: VideoSource, recipe: VideoRecipe,
  staging: string, signal: AbortSignal, inspect: (name: string) => Promise<void>) {
  async function decode(startMs: number, output: string[]) {
    signal.throwIfAborted()
    await run([
      '-v', 'error', '-xerror', '-protocol_whitelist', 'file', '-ss', (startMs / 1000).toFixed(3),
      '-noautorotate', '-i', path, '-map', '0:V:0', '-an', '-sn', '-dn', '-fps_mode', 'passthrough', ...output,
    ], { signal })
    signal.throwIfAborted()
  }

  async function png(name: string, timeMs: number, filter: string[] = []) {
    await decode(timeMs, [...filter, '-frames:v', '1', '-c:v', 'png', '-f', 'image2', '-update', '1', join(staging, name)])
    await inspect(name)
  }

  switch (recipe.kind) {
    case 'poster':
      await png('0.png', 0, ['-vf',
        'blackframe=amount=0:threshold=28,metadata=mode=select:key=lavfi.blackframe.pblack:value=98:function=less'])
      break
    case 'tail_frame': {
      const startMs = Math.max(0, source.durationMs - 1000)
      const samples = join(staging, 'tail.gray')
      await decode(startMs, [
        '-t', '1', '-vf', 'scale=' + edge + ':' + edge + ':out_range=full,format=gray',
        '-frames:v', String(maxTailFrames + 1), '-f', 'rawvideo', samples,
      ])
      const { index, tailEndsFlat } = selectTail(await readFile(samples, { signal }))
      await rm(samples)
      await png(tailEndsFlat ? 'flat.png' : '0.png', startMs, ['-vf', 'select=eq(n\\,' + index + ')'])
      break
    }
    case 'frames':
      for (const [index, timeMs] of recipe.timesMs.entries()) await png(index + '.png', timeMs)
      break
  }
}
