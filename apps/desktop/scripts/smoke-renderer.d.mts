/** Check the installed application's Hua canvas home, canvas editor, and client activation. */
export function smokeRenderer(executablePath: string, options?: {
  home?: string
  /** Path to the built desktop app when launching unpackaged Electron. */
  developmentApp?: string
  imageReplayEnv?: Record<string, string>
  screenshotPath?: string
  editorScreenshotPath?: string
  /** Open the saved canvas with this exact title instead of creating one. */
  reopenCanvasTitle?: string
  brandScreenshotDirectory?: string
  /** Wait for exit code zero before the next owner opens the same profile. */
  requireNormalExit?: boolean
  diagnosticDirectory?: string
  timeoutMs?: number
  /** Receives the main workspace's Playwright page after the canvas editor opens and the sidebar collapses with the opener and New session button visible; its rejection fails the scenario. */
  workspaceAction?: (page: unknown) => Promise<void>
}): Promise<{ hostOutput: string }>

/** Verify the saved ciphertext and profile key after each desktop or CLI exit. */
export function captureCredentialFiles(home: string, apiKey: string): Promise<() => Promise<void>>

/** Verify and capture the installed product's sidebar, plugin list and settings before opening a canvas. */
export function captureBrandPages(app: unknown, page: unknown, directory: string): Promise<void>
