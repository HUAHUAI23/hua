/** Check the installed application's Hua canvas home, canvas creation, and client activation. */
export function smokeRenderer(executablePath: string, options?: {
  home?: string
  screenshotPath?: string
  editorScreenshotPath?: string
  diagnosticDirectory?: string
  timeoutMs?: number
  /** Receives the main workspace's Playwright page after the canvas editor opens and its navigation rail settles with Settings visible; its rejection fails the scenario. */
  workspaceAction?: (page: unknown) => Promise<void>
}): Promise<{ hostOutput: string }>
