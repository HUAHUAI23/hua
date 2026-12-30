/** Audio envelope for the shared media player. Only the peaks cross the process boundary. */
import type { Ffmpeg } from '@hua/ffmpeg'

/**
 * @param run - Managed FFmpeg runner.
 * @param path - Absolute local original from the media store.
 * @param durationMs - Duration measured on import.
 * @param signal - Host shutdown and derivation deadline.
 * @returns Up to 96 normalized peak amplitudes, including zero for silent intervals.
 */
export async function waveform(run: Ffmpeg['run'], path: string, durationMs: number, signal: AbortSignal): Promise<number[]> {
  const bins = 96
  const samples = Math.max(1, Math.ceil(durationMs * 8 / bins))
  const output = await run([
    '-v', 'error', '-protocol_whitelist', 'file', '-i', path, '-map', '0:a:0',
    '-af', [
      'aresample=8000',
      `asetnsamples=n=${samples}:p=0`,
      'astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level',
      'ametadata=print:key=lavfi.astats.Overall.Peak_level:file=-',
    ].join(','), '-frames:a', String(bins), '-f', 'null', '-',
  ], { signal })
  const peaks = Array.from(output.matchAll(/^lavfi\.astats\.Overall\.Peak_level=(-inf|-?\d+(?:\.\d+)?)\r?$/gm),
    ([, value]) => value === '-inf' ? 0 : 10 ** (Number(value) / 20)).slice(0, bins)
  if (!peaks.length) throw new Error('Missing audio peaks')
  const max = Math.max(...peaks)
  return max ? peaks.map(peak => Math.round(peak / max * 100) / 100) : peaks
}
