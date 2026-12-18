/** Check the installed application's Hua canvas home, canvas creation, and client activation. */
export function smokeRenderer(executablePath: string, options?: {
  home?: string
  screenshotPath?: string
  editorScreenshotPath?: string
  diagnosticDirectory?: string
  timeoutMs?: number
}): Promise<void>
