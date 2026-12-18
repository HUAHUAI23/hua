/** Check the installed application's Hua canvas home and client activation. */
export function smokeRenderer(executablePath: string, options?: {
  home?: string
  screenshotPath?: string
  diagnosticDirectory?: string
  hideHuaBundlePreload?: string
  timeoutMs?: number
}): Promise<void>
