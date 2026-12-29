/** Check the installed application's Hua canvas home, canvas creation, and client activation. */
export function smokeRenderer(executablePath: string, options?: {
  home?: string
  /** Path to the built desktop app when launching unpackaged Electron. */
  developmentApp?: string
  imageReplayEnv?: Record<string, string>
  screenshotPath?: string
  editorScreenshotPath?: string
  brandScreenshotDirectory?: string
  /** SHA-256 of the key saved by workspaceAction, checked by a concurrent windowless instance in unsigned packages. */
  savedKeyDigest?: string
  diagnosticDirectory?: string
  timeoutMs?: number
  /** Receives the main workspace's Playwright page after the canvas editor opens and the sidebar collapses with the opener and New session button visible; its rejection fails the scenario. */
  workspaceAction?: (page: unknown) => Promise<void>
}): Promise<{ hostOutput: string }>

/** Verify and capture the installed product's sidebar, plugin list and settings before opening a canvas. */
export function captureBrandPages(app: unknown, page: unknown, directory: string): Promise<void>
