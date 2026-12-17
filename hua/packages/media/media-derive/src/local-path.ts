/** Accept only drive-qualified Windows paths or single-rooted POSIX paths on the active Host. */
export function assertLocalPath(path: string, label: string, platform = process.platform): void {
  const local = platform === 'win32' ? /^[a-z]:[\\/](?![\\/])/i.test(path) : /^\/(?![\\/])/.test(path)
  if (!local || path.includes('\0')) throw new RangeError(`${label} must be an absolute local path`)
}
