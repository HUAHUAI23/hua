/** Check the installed application's Hua canvas home, canvas creation, and client activation. */
export function smokeRenderer(executablePath: string, options?: {
  home?: string
  screenshotPath?: string
  editorScreenshotPath?: string
  diagnosticDirectory?: string
  timeoutMs?: number
  /** Save this key through the welcome window instead of skipping it. */
  apiKey?: string
  /** Reject any welcome window, as a HOME with a saved key opens the workspace directly. */
  forbidWelcome?: boolean
}): Promise<{ hostOutput: string }>
