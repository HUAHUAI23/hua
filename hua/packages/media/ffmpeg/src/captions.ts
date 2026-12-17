/** Probe the pinned Chinese font and libass with two distinct subtitles and a blank frame. */
import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Ffmpeg } from './index.ts'
import { verifyResource } from './resource.ts'

const font = 'NotoSansCJK-Regular.ttc'
const sha256 = 'b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a'

/**
 * libass loads every file from fontsdir, relative to the subprocess working directory.
 * @param root - Canonical resource root of the verified executable.
 */
export async function verifyCaptionFont(root: string) {
  const fonts = join(root, 'fonts')
  await verifyResource(join(fonts, font), sha256)
  if ((await readdir(fonts)).length !== 1) throw new Error('Unexpected additional font resources')
}

/**
 * Reject missing frames, invisible text and identical replacement glyphs.
 * @param ffmpeg - Verified Host service.
 * @param dir - Private temporary directory removed by the caller.
 * @param signal - Cancels rendering.
 */
export async function checkCaptionFrames(ffmpeg: Ffmpeg, dir: string, signal: AbortSignal) {
  const srt = join(dir, 'probe.srt')
  const fontConfigFile = join(dir, 'fonts.conf')
  await writeFile(fontConfigFile, '<fontconfig></fontconfig>', { signal })
  await writeFile(srt, '1\n00:00:00,000 --> 00:00:00,100\n中\n\n2\n00:00:00,100 --> 00:00:00,200\n文\n', { signal })
  // Escape the filter option first, then the enclosing filtergraph. No shell is involved.
  const filename = srt.replace(/[\\':]/g, '\\$&').replace(/[\\'[\],;]/g, '\\$&')
  const hashes = await ffmpeg.run([
    '-f', 'lavfi', '-i', 'color=s=320x180:d=0.3:r=10',
    '-vf', "subtitles=filename=" + filename + ":fontsdir=fonts:force_style='Fontname=Noto Sans CJK SC,Fontsize=60'",
    '-f', 'framehash', '-',
  ], { signal, fontConfigFile })
  const frames = Array.from(hashes.matchAll(/^0,.*,\s*([0-9a-f]{64})\s*$/gm), match => match[1])
  if (frames.length !== 3 || new Set(frames).size !== 3) throw new Error('Missing or indistinguishable Chinese glyphs')
}
