import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { newConnectionId } from '../packages/foundation/ids/src/index.ts'
import {
  startAsyncProviderReplay,
  type AsyncProviderReplayOptions,
  type AsyncProviderReplayServer,
} from './fixtures/async-providers.ts'
import { replayImages } from './images.ts'
import {
  approveSpend,
  editDocument,
  expectAssetVisible,
  listNodeVersions,
  openAssetsBoard,
  openDocumentsPanel,
  rejectSpend,
  selectDocument,
  selectNodeVersion,
  waitForApprovalPrompt,
  type ApproveSpendOptions,
  type EditDocumentOptions,
  type NodeVersionTarget,
} from './helpers/index.ts'
import { _electron, expect, type ConsoleMessage, type Locator, type Page } from 'playwright/test'
import { prepareDevelopmentProject } from '../../apps/desktop/scripts/development-project.ts'
import { resolveDesktopDevelopmentTarget } from '../../apps/desktop/scripts/desktop-build-paths.mjs'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../../apps/desktop/src/host-protocol.ts'
import { startHuaMockLlmServer } from '../../apps/desktop/scripts/hua-mock-llm.ts'

interface ReplayLlmServer {
  readonly baseURL: string
  readonly close: () => Promise<void>
}

interface ReplayOptions {
  llm?: (options: { readonly apiKey: string; readonly defaultReply: string }) => Promise<ReplayLlmServer>
  beforeImage?: () => Promise<void>
  beforePoll?: () => Promise<void>
  asyncImage?: boolean
  /** Enable full M2 image + async video provider replay (`startAsyncProviderReplay`). */
  asyncProviders?: AsyncProviderReplayOptions
}

const root = resolve(import.meta.dirname, '../..')
const desktop = join(root, 'apps/desktop')
const requireDesktop = createRequire(join(desktop, 'package.json'))

/** Build the workspace-backed Desktop project inside the disposable home. */
function project(home: string, electron: string) {
  return prepareDevelopmentProject({
    projectDir: join(home, 'project'),
    cliDir: join(root, 'apps/cli'),
    hostDir: join(root, 'apps/desktop-host'),
    dependencyDir: join(root, 'node_modules/.pnpm/node_modules'),
    target: resolveDesktopDevelopmentTarget(),
    release: {
      schemaVersion: 1,
      version: requireDesktop('./package.json').version,
      pnpmVersion: requireDesktop('./node_modules/pnpm/package.json').version,
      hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
      nodeVersion: execFileSync(electron, ['-p', 'process.versions.node'], {
        encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      }).trim(),
    },
  })
}

async function prepareManagedFfmpegEnv(home: string): Promise<Record<string, string>> {
  if (
    process.env.HUA_FFMPEG_ROOT
    && process.env.HUA_FFMPEG_VERSION
    && process.env.HUA_FFMPEG_SHA256
    && process.env.HUA_FFPROBE_SHA256
  ) {
    return {
      HUA_FFMPEG_ROOT: process.env.HUA_FFMPEG_ROOT,
      HUA_FFMPEG_VERSION: process.env.HUA_FFMPEG_VERSION,
      HUA_FFMPEG_SHA256: process.env.HUA_FFMPEG_SHA256,
      HUA_FFPROBE_SHA256: process.env.HUA_FFPROBE_SHA256,
    }
  }
  const resourceRoot = join(await realpath(home), 'ffmpeg-bin')
  const binDir = join(resourceRoot, 'bin')
  await mkdir(binDir, { recursive: true })
  const ext = process.platform === 'win32' ? '.exe' : ''
  const resolveTool = (tool: 'ffmpeg' | 'ffprobe'): string => {
    if (process.env.HUA_FFMPEG_ROOT) return join(process.env.HUA_FFMPEG_ROOT, 'bin', `${tool}${ext}`)
    const locator = process.platform === 'win32' ? 'where' : 'which'
    return execFileSync(locator, [tool], { encoding: 'utf8' }).trim().split(/\r?\n/)[0]!
  }
  const installTool = async (tool: 'ffmpeg' | 'ffprobe') => {
    const target = join(binDir, `${tool}${ext}`)
    await copyFile(resolveTool(tool), target)
    const sha256 = createHash('sha256').update(await readFile(target)).digest('hex')
    return { path: target, sha256 }
  }
  const ffmpegBin = await installTool('ffmpeg')
  const ffprobeBin = await installTool('ffprobe')
  const versionOutput = execFileSync(ffmpegBin.path, ['-version'], { encoding: 'utf8' })
  const version = versionOutput.split(/\s+/)[2]
  if (!version) throw new Error('Unable to determine local ffmpeg version for E2E fixture')
  return {
    HUA_FFMPEG_ROOT: resourceRoot,
    HUA_FFMPEG_VERSION: version,
    HUA_FFMPEG_SHA256: ffmpegBin.sha256,
    HUA_FFPROBE_SHA256: ffprobeBin.sha256,
  }
}

/** Only loopback providers and per-run dummy keys are available to the test profile. */
export async function configureByok(home: string, options: ReplayOptions = {}) {
  const patch = join(home, 'providers.yml')
  const llmPatch = await readFile(join(root, 'hua/profiles/hua/mock.patch.yml'), 'utf8')
  const useAsyncProviders = options.asyncProviders !== undefined
  await writeFile(patch, llmPatch + `
- id: workspace-controller
  config:
    documentsDirectory: ${JSON.stringify(join(home, 'Documents'))}
- id: hua-generation-route
  disabled: true
- id: hua-generation-openai-images
  disabled: true
${useAsyncProviders ? `- id: hua-generation-volcengine-ark
  disabled: true
- insert:
    - id: hua-async-provider-replay
      name: ${JSON.stringify(join(import.meta.dirname, 'async-provider-plugin.mjs'))}
` : `- insert:
    - id: hua-image-replay
      name: ${JSON.stringify(join(import.meta.dirname, 'image-provider.mjs'))}
`}`)

  const apiKey = randomUUID()
  const connectionId = newConnectionId()
  const videoConnectionId = newConnectionId()
  const llm = await (options.llm ?? startHuaMockLlmServer)({ apiKey, defaultReply: 'Hua mock reply' })

  if (useAsyncProviders) {
    const [providerReplay, ffmpegEnv] = await Promise.all([
      startAsyncProviderReplay(apiKey, options.asyncProviders),
      prepareManagedFfmpegEnv(home),
    ]).catch(async error => {
      await llm.close()
      throw error
    })
    const env: Record<string, string> = {
      ...ffmpegEnv,
      HUA_MODEL_MODE: 'mock',
      HUA_MOCK_LLM_URL: llm.baseURL,
      HUA_MOCK_API_KEY: apiKey,
      HUA_MOCK_CONNECTION_ID: connectionId,
      HUA_MOCK_VIDEO_CONNECTION_ID: videoConnectionId,
      HUA_MOCK_IMAGE_ASYNC: options.asyncImage ? '1' : '0',
      HUA_DESKTOP_MODEL_PATCH: patch,
      HUA_MOCK_PROVIDER_URL: providerReplay.endpoint,
      HUA_MOCK_PROVIDER_ORIGIN: providerReplay.logicalOrigin,
    }
    return {
      requests: providerReplay.imageRequests,
      providerReplay,
      env,
      close: () => Promise.all([llm.close(), providerReplay.close()]),
    }
  }

  const image = await replayImages(apiKey, {
    beforeImage: options.beforeImage,
    beforePoll: options.beforePoll,
  }).catch(async error => {
    await llm.close()
    throw error
  })
  const env: Record<string, string> = {
    HUA_MODEL_MODE: 'mock',
    HUA_MOCK_LLM_URL: llm.baseURL,
    HUA_MOCK_API_KEY: apiKey,
    HUA_MOCK_CONNECTION_ID: connectionId,
    HUA_MOCK_IMAGE_ASYNC: options.asyncImage ? '1' : '0',
    HUA_DESKTOP_MODEL_PATCH: patch,
    HUA_MOCK_IMAGE_URL: image.endpoint,
  }
  return {
    requests: image.requests,
    providerReplay: undefined as AsyncProviderReplayServer | undefined,
    env,
    close: () => Promise.all([llm.close(), image.close()]),
  }
}

interface PreparedVideoChainResult {
  readonly shot1VideoId: string
  readonly shot2VideoId: string
  readonly shot3VideoId: string
  readonly nodeIds: readonly [string, string, string]
  readonly seq: number
}

function workspace(
  page: Page,
  home: string,
  requests: unknown[],
  providerReplay: AsyncProviderReplayServer | undefined,
  restart: () => Promise<Page>,
) {
  const handle = {
    page, home, requests, providerReplay,
    async prepareVideoChain(canvasId: string, shot1ImageNodeId?: string): Promise<PreparedVideoChainResult> {
      const raw = await readFile(join(home, 'e2e-control.json'), 'utf8')
      const { port } = JSON.parse(raw) as { port: number }
      const response = await fetch(`http://127.0.0.1:${String(port)}/prepare-video-chain`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ canvasId, ...(shot1ImageNodeId ? { shot1ImageNodeId } : {}) }),
      })
      if (!response.ok) {
        throw new Error(`prepareVideoChain failed with HTTP ${String(response.status)}: ${await response.text()}`)
      }
      return await response.json() as PreparedVideoChainResult
    },
    async openCanvas() {
      await handle.page.getByText(/^(Canvas|画布)$/).first().click()
      await handle.page.getByRole('button', { name: /^(New canvas|新建画布)$/ }).click()
      await expect(handle.page.getByRole('heading', { name: /Untitled canvas|未命名画布/ })).toBeVisible()
    },
    async reopenCanvas(title: RegExp = /Untitled canvas 1|未命名画布 1/) {
      await handle.page.getByText(/^(Canvas|画布)$/).first().click()
      await handle.page.getByRole('button', { name: title }).click()
      await expect(handle.page.getByRole('heading', { name: title })).toBeVisible()
    },
    async chat(text: string) {
      const input = handle.page.getByPlaceholder(/Describe what you want to create|描述你想创作的内容/)
      await input.fill(text)
      await handle.page.getByRole('button', { name: /^(Send|发送)$/ }).click()
    },
    async waitForNode(text: string) {
      const node = handle.page.locator('.react-flow__node').filter({ hasText: text }).first()
      await expect(node).toBeVisible()
      return node
    },
    waitForApprovalPrompt() {
      return waitForApprovalPrompt(handle.page)
    },
    approveSpend(options?: ApproveSpendOptions) {
      return approveSpend(handle.page, options)
    },
    rejectSpend() {
      return rejectSpend(handle.page)
    },
    openAssetsBoard() {
      return openAssetsBoard(handle.page)
    },
    expectAssetVisible(nameOrRef: string | RegExp) {
      return expectAssetVisible(handle.page, nameOrRef)
    },
    openDocumentsPanel() {
      return openDocumentsPanel(handle.page)
    },
    selectDocument(title: string | RegExp) {
      return selectDocument(handle.page, title)
    },
    editDocument(options: EditDocumentOptions) {
      return editDocument(handle.page, options)
    },
    listNodeVersions(node: Locator) {
      return listNodeVersions(handle.page, node)
    },
    selectNodeVersion(node: Locator, target: NodeVersionTarget) {
      return selectNodeVersion(handle.page, node, target)
    },
    async restart() {
      handle.page = await restart()
      return handle.page
    },
  }
  return handle
}

/** The boot audit runs before the renderer replaces the boot page, including on restart. */
async function waitForClientActivation(page: Page) {
  const failure = Promise.withResolvers<never>()
  const inspect = (message: ConsoleMessage) => {
    const text = message.text()
    if (/\bentr(?:y|ies) did not activate\b/u.test(text)) failure.reject(new Error(text))
  }
  page.on('console', inspect)
  try {
    await Promise.race([
      failure.promise,
      (async () => {
        // firstWindow can resolve after the initial console warning.
        for (const message of await page.consoleMessages({ filter: 'all' })) inspect(message)
        await page.locator('#root > :not([data-dsh-boot])').first().waitFor({ state: 'attached' })
      })(),
    ])
  } finally {
    page.off('console', inspect)
  }
}

/** Launch the real built Electron main, Host and renderer with independent profile and browser state. */
export async function withApp(run: (app: ReturnType<typeof workspace>) => Promise<void>, options: ReplayOptions = {}) {
  const home = await mkdtemp(join(tmpdir(), 'hua-e2e-'))
  try {
    const executablePath: string = requireDesktop('electron')
    const projectDir = project(home, executablePath)
    const providers = await configureByok(home, options)
    try {
      const userData = join(home, 'electron')
      const launch = async () => {
        const app = await _electron.launch({
          executablePath,
          args: ['--disable-gpu', '--disable-background-networking', '--user-data-dir=' + userData, desktop],
          cwd: desktop,
          env: {
            ...process.env, ...providers.env,
            HOME: home,
            HUA_HOME: home,
            DSH_HOME: join(home, 'dsh'),
            DSH_DESKTOP_USER_DATA_DIR: userData,
            DSH_DESKTOP_DSH_DIR: projectDir,
            DSH_DESKTOP_PRIMARY_RUNTIME_DIR: join(home, 'primary-runtime'),
            DSH_DESKTOP_OPEN_DEVTOOLS: '0',
            HUA_DESKTOP_PROFILE_DIR: join(home, 'profiles/hua'),
          },
        })
        try {
          const page = await app.firstWindow()
          page.setDefaultTimeout(30_000)
          await app.evaluate(({ dialog }) => {
            dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
          })
          await waitForClientActivation(page)
          return { app, page }
        } catch (error) {
          await app.close()
          throw error
        }
      }
      let current = await launch()
      try {
        await run(workspace(current.page, home, providers.requests, providers.providerReplay, async () => {
          await current.app.close()
          current = await launch()
          return current.page
        }))
      } finally {
        await current.app.close()
      }
    } finally {
      await providers.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
