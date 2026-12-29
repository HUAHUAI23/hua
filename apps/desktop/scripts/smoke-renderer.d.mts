/** Check the installed application's Hua canvas home, canvas creation, and client activation. */
export function smokeRenderer(executablePath: string, options?: {
  home?: string
  /** Path to the built desktop app when launching unpackaged Electron. */
  developmentApp?: string
  imageReplayEnv?: Record<string, string>
  screenshotPath?: string
  editorScreenshotPath?: string
  brandScreenshotDirectory?: string
  /** SHA-256 of the key saved by workspaceAction, checked after normal desktop exit by a windowless instance in unsigned packages. */
  savedKeyDigest?: string
  diagnosticDirectory?: string
  timeoutMs?: number
  /** Receives the main workspace's Playwright page after the canvas editor opens and the sidebar collapses with the opener and New session button visible; its rejection fails the scenario. */
  workspaceAction?: (page: unknown) => Promise<void>
}): Promise<{ hostOutput: string }>

/** Digest of the encrypted profile key in the isolated desktop home, when present. */
export function profileKeyDigest(home: string): Promise<string | undefined>

/** Verify and capture the installed product's sidebar, plugin list and settings before opening a canvas. */
export function captureBrandPages(app: unknown, page: unknown, directory: string): Promise<void>
