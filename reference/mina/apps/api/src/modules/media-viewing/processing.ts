import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runBoundedCommand } from '../../lib/process/run-command'

export interface ViewingRange { fromMs: number; toMs: number; close: boolean }
export function frameTimes(range: ViewingRange): number[] {
  const step = range.close ? 250 : 500
  const count = Math.max(1, Math.ceil((range.toMs - range.fromMs) / step))
  return Array.from({ length: range.close ? Math.min(12, count) : count }, (_, i) =>
    (range.fromMs + Math.min(range.toMs - range.fromMs - 1, range.close && count > 12 ? i * (range.toMs - range.fromMs) / 12 : i * step)) / 1000)
}
/**
 * `economy`: six frames per image, each fitted in a 512 (768 close) square. `quality`: every frame
 * its own image at the source's resolution (docs/design/agent-plaza/30 §A1). Times travel as text,
 * never painted onto the picture.
 */
export async function frameSheets(path: string, range: ViewingRange, workDir: string, signal?: AbortSignal, detail: 'quality' | 'economy' = 'economy'): Promise<Array<{ times: number[]; bytes: Uint8Array }>> {
  const times = frameTimes(range), sheets: Array<{ times: number[]; bytes: Uint8Array }> = []
  if (detail === 'quality') {
    for (const [index, time] of times.entries()) {
      const out = join(workDir, `frame-${index}.jpg`)
      await runBoundedCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-threads', '1', '-ss', String(time), '-i', path, '-frames:v', '1', '-q:v', '2', out], { timeoutMs: 60_000, ...(signal ? { signal } : {}) })
      sheets.push({ times: [time], bytes: new Uint8Array(await readFile(out)) })
    }
    return sheets
  }
  for (let offset = 0; offset < times.length; offset += 6) {
    const group = times.slice(offset, offset + 6), width = range.close ? 768 : 512
    const out = join(workDir, `sheet-${offset}.jpg`)
    const scale = group.map((_, i) => `[${i}:v]scale=${width}:${width}:force_original_aspect_ratio=decrease,pad=${width}:${width}:(ow-iw)/2:(oh-ih)/2,setsar=1[f${i}]`).join(';')
    const layout = ['0_0', 'w0_0', '0_h0', 'w0_h0', '0_h0+h2', 'w0_h0+h2']
    const graph = group.length === 1 ? `[0:v]scale=${width}:-2,setsar=1` : `${scale};${group.map((_, i) => `[f${i}]`).join('')}xstack=inputs=${group.length}:layout=${layout.slice(0, group.length).join('|')}:fill=black`
    await runBoundedCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-threads', '1', '-filter_complex_threads', '1', ...group.flatMap(time => ['-ss', String(time), '-i', path]), '-filter_complex', graph, '-frames:v', '1', '-q:v', '4', out], { timeoutMs: 60_000, ...(signal ? { signal } : {}) })
    sheets.push({ times: group, bytes: new Uint8Array(await readFile(out)) })
  }
  return sheets
}

export function soundTimeline(pauses: Array<{ start: number; end: number }>, from: number, to: number) {
  const silent = pauses.map(p => ({ from: Math.max(from, p.start), to: Math.min(to, p.end) })).filter(p => p.to > p.from)
  const speech: Array<{ from: number; to: number; text?: string }> = []
  let cursor = from
  for (const pause of silent) { if (pause.from > cursor) speech.push({ from: cursor, to: pause.from }); cursor = Math.max(cursor, pause.to) }
  if (cursor < to) speech.push({ from: cursor, to })
  return { speech, pauses: silent, recognized: false }
}
