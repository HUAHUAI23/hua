import { expandSidebar } from './helpers/sidebar.ts'
import type { PreparedThreeShotVideoChain } from './fixtures/three-shot-video-chain.ts'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, realpathSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
import { stubSafeStorage } from './helpers/safe-storage.ts'
import { generationNode } from './helpers/product-ui.ts'
import {
  approveSpend,
  editDocument,
  expectAssetVisible,
  listNodeVersions,
  openAssetsBoard,
  rejectSpend,
  selectNodeVersion,
  waitForApprovalPrompt,
  type ApproveSpendOptions,
  type EditDocumentOptions,
  type NodeVersionTarget,
} from './helpers/index.ts'
import { _electron, expect, test, type ConsoleMessage, type ElectronApplication, type Locator, type Page } from 'playwright/test'
import { prepareDevelopmentProject } from '../../apps/desktop/scripts/development-project.ts'
import { resolveDesktopDevelopmentTarget } from '../../apps/desktop/scripts/desktop-build-paths.mjs'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../../apps/desktop/src/host-protocol.ts'
import { routeDownloads } from './helpers/media-page.mjs'
import { startHuaMockLlmServer } from '../../apps/desktop/scripts/hua-mock-llm.ts'

export interface PreparedEpisodeSections {
  readonly canvasId: string
  readonly assetsSectionId: string
  readonly shotsSectionId: string
  readonly leadAssetId: string
  readonly sceneFlowId: string
  readonly sceneFrontId: string
  readonly sceneSideId: string
  readonly shot1Id: string
  readonly freeNoteId: string
  readonly seq: number
}

interface ReplayLlmServer {
  readonly baseURL: string
  readonly close: () => Promise<void>
}

type ModelMode = 'product' | 'replay'

interface ReplayOptions {
  /** Observe Desktop startup markers without polling the renderer. */
  onMainOutput?: (text: string) => void
  /** Use the unpatched product model plugins with the isolated cloud. */
  models?: ModelMode
  /** Exercise startup actions before the first session is selected. */
  immediateStartup?: boolean
  prepareHome?: (home: string) => Promise<void>
  llm?: (options: { readonly apiKey: string; readonly defaultReply: string }) => Promise<ReplayLlmServer>
  beforeImage?: () => Promise<void>
  beforePoll?: () => Promise<void>
  asyncImage?: boolean
  /** `false` starts without any saved connection, for tests that add one themselves. */
  imageConnection?: boolean
  /** 在模拟模式下保留产品的生成插件、预留厂商和路由，供离线添加官方服务。 */
  builtInGeneration?: boolean
  mediaImport?: boolean
  downloadFile?: string
  /** Ordered save destinations for a batch of native downloads. */
  downloadFiles?: readonly string[]
  /** Linux 保存对话框返回隔离目录下的成片路径。 */
  saveMovie?: boolean
  expectHostExit?: boolean
  /** Patch entries appended after the mock profile; a later entry replaces the config of an earlier one. */
  patch?: string
  /** 不预置连接，生成请求经产品路由发往这个本机模拟厂商。桌面端在 Host 继续任务前替换系统钥匙串。 */
  vendorOrigin?: string
  /** Enable full M2 image + async video provider replay (`startAsyncProviderReplay`). */
  asyncProviders?: AsyncProviderReplayOptions
}

const root = resolve(import.meta.dirname, '../..')
const desktop = join(root, 'apps/desktop')
const requireDesktop = createRequire(join(desktop, 'package.json'))

/** Build the workspace-backed Desktop project inside the disposable home. */
export function desktopProject(home: string) {
  const executablePath: string = requireDesktop('electron')
  const projectDir = prepareDevelopmentProject({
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
      nodeVersion: execFileSync(executablePath, ['-p', 'process.versions.node'], {
        encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      }).trim(),
    },
  })
  return { desktop, executablePath, projectDir }
}

/**
 * Fetch and decode the generated media's WebP preview in the renderer.
 * @param image - Canvas node image showing the stored original.
 * @returns Thumbnail bytes for the acceptance artifact.
 */
export async function generatedThumbnail(image: Locator) {
  return image.evaluate(async element => {
    if (!(element instanceof HTMLImageElement)) throw new Error('Expected a generated image')
    await element.decode()
    const url = new URL(element.src)
    if (!url.pathname.startsWith('/hua/media/')) throw new Error('Expected a stored media URL')
    url.search = '?v=thumb&rev=1'
    const response = await fetch(url)
    const blob = await response.blob()
    if (!response.ok || blob.type !== 'image/webp') throw new Error('Expected a WebP thumbnail')
    const bitmap = await createImageBitmap(blob)
    bitmap.close()
    return Array.from(new Uint8Array(await blob.arrayBuffer()))
  })
}

/** Only loopback providers and per-run dummy keys are available to the test profile. */
export async function configureByok(home: string, options: ReplayOptions = {}) {
  const patch = join(home, 'providers.yml')
  const llmPatch = await readFile(join(root, 'hua/profiles/hua/mock.patch.yml'), 'utf8')
  const useAsyncProviders = options.asyncProviders !== undefined
  // 加载器只转换插入条目的路径，预留厂商的模块名也要使用同一个文件 URL。
  const replay = new URL('./async-provider-plugin.mjs', import.meta.url).href
  const imageModule = options.vendorOrigin ? '@hua/generation-openai-images' : new URL('./image-provider.mjs', import.meta.url).href
  const generationPatch = `- id: hua-connections
  config:
    reservedVendors:
      - { module: ${JSON.stringify(useAsyncProviders ? replay : '@hua/generation-volcengine-ark')}, id: volcengine, name: 'Volcengine · 火山方舟' }
      - { module: ${JSON.stringify(useAsyncProviders ? replay : imageModule)}, id: openai, name: OpenAI }
      - { module: '@hua/generation-google-genai', id: google, name: Google AI Studio }
- id: hua-generation-route
  disabled: true
- id: hua-generation-vendor-openai-images
  disabled: true
${useAsyncProviders ? `- id: hua-generation-vendor-volcengine-ark
  disabled: true
- insert:
    - id: hua-async-provider-replay
      name: ${JSON.stringify(replay)}
` : options.vendorOrigin ? `- insert:
    - id: hua-vendor-route
      name: ${JSON.stringify(join(import.meta.dirname, 'vendor-route-plugin.mjs'))}
      config:
        origin: ${JSON.stringify(options.vendorOrigin)}
` : `- insert:
    - id: hua-image-replay
      name: ${JSON.stringify(imageModule)}
`}`
  await writeFile(patch, llmPatch + `
- id: workspace-controller
  config:
    documentsDirectory: ${JSON.stringify(join(home, 'Documents'))}
${options.builtInGeneration ? '' : generationPatch}${options.patch ?? ''}`)

  const apiKey = randomUUID()
  const connectionId = newConnectionId()
  const videoConnectionId = newConnectionId()
  const llm = await (options.llm ?? startHuaMockLlmServer)({ apiKey, defaultReply: 'Hua mock reply' })

  if (useAsyncProviders) {
    const providerReplay = await startAsyncProviderReplay(apiKey, options.asyncProviders).catch(async error => {
      await llm.close()
      throw error
    })
    const env: Record<string, string> = {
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
  return {
    requests: image.requests,
    providerReplay: undefined,
    env: {
      HUA_MODEL_MODE: 'mock',
      ...(options.expectHostExit ? { HUA_TEST_HOST_PID_FILE: join(home, 'host.pid') } : {}),
      HUA_MOCK_LLM_URL: llm.baseURL,
      HUA_MOCK_API_KEY: apiKey,
      HUA_MOCK_CONNECTION_ID: connectionId,
      HUA_MOCK_IMAGE_ASYNC: options.asyncImage ? '1' : '0',
      HUA_MOCK_IMAGE_CONNECTION: options.imageConnection === false ? '0' : '1',
      HUA_DESKTOP_MODEL_PATCH: patch,
      HUA_MOCK_IMAGE_URL: image.endpoint,
    },
    close: () => Promise.all([llm.close(), image.close()]),
  }
}

/**
 * 等主视图选中首个会话后再打开依赖当前工作区的面板。
 * @param page - 使用全新用户目录启动的窗口。
 */
export async function waitForInitialSession(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const saved = localStorage.getItem('dsh.sessions.current')
    return saved === null ? null : JSON.parse(saved)
  }), { message: '等待默认工作区的首个会话' }).toMatchObject({ sessionId: expect.stringMatching(/\S/u) })
}

/**
 * Wait for the target canvas, the hidden navigation and a stable editor position.
 * @param page - Main window.
 * @param title - Expected canvas heading.
 * @returns A promise that resolves once the editor stops moving.
 */
export async function waitForEditorLayout(page: Page, title: RegExp) {
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  await expect(page.locator('[data-sidebar-collapsed]')).toHaveCount(1)
  const editor = page.locator('main[data-mode]')
  let previous = ''
  await expect.poll(async () => {
    const box = await editor.boundingBox()
    const current = box ? `${String(box.x)},${String(box.width)}` : ''
    const settled = current !== '' && current === previous
    previous = current
    return settled
  }, { intervals: [150] }).toBe(true)
}

function workspace(
  page: Page,
  home: string,
  requests: unknown[],
  providerReplay: AsyncProviderReplayServer | undefined,
  restart: (models?: ModelMode, whileClosed?: () => Promise<void>) => Promise<Page>,
  env: Readonly<Record<string, string>>,
  resize: (width: number, height: number) => Promise<void>,
  electron: () => ElectronApplication,
) {
  const handle = {
    page, home, requests, providerReplay,
    /** Environment that points another Host at the same mock providers. */
    env,
    /** The running Electron application, for evaluating in the main process. */
    electron,
    async prepareVideoChain(canvasId?: string, shot1ImageNodeId?: string): Promise<PreparedThreeShotVideoChain> {
      const raw = await readFile(join(home, 'e2e-control.json'), 'utf8')
      const { port, token } = JSON.parse(raw) as { port: number; token: string }
      const response = await fetch(`http://127.0.0.1:${String(port)}/prepare-video-chain`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ ...(canvasId ? { canvasId } : {}), ...(shot1ImageNodeId ? { shot1ImageNodeId } : {}) }),
      })
      if (!response.ok) {
        throw new Error(`prepareVideoChain failed with HTTP ${String(response.status)}: ${await response.text()}`)
      }
      return await response.json() as PreparedThreeShotVideoChain
    },
    async prepareSections(canvasId?: string): Promise<PreparedEpisodeSections> {
      const raw = await readFile(join(home, 'e2e-control.json'), 'utf8')
      const { port, token } = JSON.parse(raw) as { port: number; token: string }
      const response = await fetch(`http://127.0.0.1:${String(port)}/prepare-sections`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(canvasId ? { canvasId } : {}),
      })
      if (!response.ok) {
        throw new Error(`prepareSections failed with HTTP ${String(response.status)}: ${await response.text()}`)
      }
      return await response.json() as PreparedEpisodeSections
    },
    async openCanvas() {
      await expandSidebar(handle.page)
      await handle.page.getByRole('navigation', { name: /^(Global panels|全局面板)$/ }).getByRole('button', { name: /^(Canvas|画布)$/ }).click()
      await handle.page.getByRole('list').getByRole('button', { name: /^(New canvas|新建画布)$/ }).click()
      await waitForEditorLayout(handle.page, /Untitled canvas|未命名画布/)
    },
    async reopenCanvas(title: RegExp = /Untitled canvas 1|未命名画布 1/) {
      await expandSidebar(handle.page)
      await handle.page.getByRole('navigation', { name: /^(Global panels|全局面板)$/ }).getByRole('button', { name: /^(Canvas|画布)$/ }).click()
      await handle.page.getByRole('list').getByTitle(title).click()
      await waitForEditorLayout(handle.page, title)
    },
    async chat(text: string) {
      const input = handle.page.locator('main[data-mode] aside [data-composer-input][contenteditable=true]')
      await input.fill(text)
      await handle.page.getByRole('button', { name: /^(Send message|发送消息)$/ }).click()
    },
    async waitForNode(title: string | RegExp) {
      const node = generationNode(handle.page, title)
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
    editDocument(options: EditDocumentOptions) {
      return editDocument(handle.page, options)
    },
    listNodeVersions(node: Locator) {
      return listNodeVersions(node)
    },
    selectNodeVersion(node: Locator, target: NodeVersionTarget) {
      return selectNodeVersion(node, target)
    },
    /** `whileClosed` runs after the application exits and before it starts again. */
    async restart(models?: ModelMode, whileClosed?: () => Promise<void>) {
      handle.page = await restart(models, whileClosed)
      return handle.page
    },
    /** Resize the main window's content area, for screenshots at a fixed width. */
    resizeWindow(width: number, height: number) {
      return resize(width, height)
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

/** @returns 两端共用的固定版 FFmpeg 资源及校验值。 */
export function mediaImportEnv() {
  const rawRoot = process.env.HUA_FFMPEG_ROOT
  if (!rawRoot) throw new Error('Set HUA_FFMPEG_ROOT to the managed E2E bundle (see hua/e2e/README.md)')
  const root = realpathSync(rawRoot)
  // Linux x64 manifest for prepare-e2e-ffmpeg.sh. The Host verifies both files before use.
  return {
    HUA_FFMPEG_ROOT: root,
    HUA_FFMPEG_VERSION: process.env.HUA_FFMPEG_VERSION ?? 'n8.1.3-27-g8dca1586f4-20261031',
    HUA_FFMPEG_SHA256: process.env.HUA_FFMPEG_SHA256 ?? '202dbe9d291bc4f49367f6fb8d2b15984e818cecc458b2c3ffa9501dfe6d8abc',
    HUA_FFPROBE_SHA256: process.env.HUA_FFPROBE_SHA256 ?? '55e61c69649e72d1d5e97b960a29e9bb597f272e9cdc743f3ea2195d12cbf570',
  }
}

/**
 * Append the output of Electron main, Host and renderer to `desktop.log` in the test's output directory.
 * Lines are written as they arrive, so the log also survives a test timeout.
 */
function recordLogs(app: ElectronApplication, page: Page, onMainOutput: ReplayOptions['onMainOutput']) {
  const { outputDir } = test.info()
  mkdirSync(outputDir, { recursive: true })
  const write = (source: string, text: string) => {
    const line = text.trimEnd().replaceAll(/(token=)[^\s&"']+/g, '$1[redacted]')
    if (source === 'main') onMainOutput?.(line)
    appendFileSync(join(outputDir, 'desktop.log'), `[${source}] ${line}\n`)
  }
  const child = app.process()
  child.stdout?.on('data', (chunk: Buffer) => { write('main', chunk.toString()) })
  child.stderr?.on('data', (chunk: Buffer) => { write('main', chunk.toString()) })
  page.on('console', message => { write('renderer ' + message.type(), message.text()) })
  page.on('pageerror', error => { write('renderer error', error.stack ?? error.message) })
}

/** Save `failure.png`. A window that already closed or stopped responding has no screenshot; the test error stays primary. */
async function saveFailureScreenshot(page: Page) {
  await page.screenshot({ path: test.info().outputPath('failure.png'), timeout: 5_000 }).catch((error: unknown) => {
    console.error('Could not save the failure screenshot:', error)
  })
}

/** Launch the real built Electron main, Host and renderer with independent profile and browser state. */
export async function withApp(run: (app: ReturnType<typeof workspace>) => Promise<void>, options: ReplayOptions = {}) {
  const startedAt = Date.now()
  const home = await mkdtemp(join(tmpdir(), 'hua-e2e-'))
  try {
    await options.prepareHome?.(home)
    const { executablePath, projectDir } = desktopProject(home)
    if (options.saveMovie) {
      await writeFile(join(home, 'zenity'), `#!/bin/sh
case "$*" in
  *--directory*) echo "$HUA_HOME/materials" ;;
  *) echo "$HUA_HOME/movie.mp4" ;;
esac
`, { mode: 0o700 })
    }
    const providers = await configureByok(home, options)
    try {
      const userData = join(home, 'electron')
      const launch = async (models = options.models) => {
        const app = await _electron.launch({
          executablePath,
          args: ['--disable-gpu', '--disable-background-networking', '--user-data-dir=' + userData, desktop],
          cwd: desktop,
          env: {
            ...process.env,
            ...(models === 'product' ? { HUA_MODEL_MODE: 'real', HUA_DESKTOP_MODEL_PATCH: '' } : providers.env),
            ...(options.mediaImport && mediaImportEnv()),
            ...(options.saveMovie && { PATH: `${home}:${process.env.PATH}` }),
            HOME: home,
            XDG_CONFIG_HOME: join(home, '.config'),
            HUA_IMAGE_NODE: process.execPath,
            HUA_HOME: home,
            DSH_HOME: join(home, 'dsh'),
            DSH_DESKTOP_USER_DATA_DIR: userData,
            DSH_DESKTOP_DSH_DIR: projectDir,
            DSH_DESKTOP_PRIMARY_RUNTIME_DIR: join(home, 'primary-runtime'),
            DSH_DESKTOP_OPEN_DEVTOOLS: '0',
            DSH_DESKTOP_HOST_STDERR: '1',
            HUA_DESKTOP_PROFILE_DIR: join(home, 'profiles/hua'),
          },
        })
        try {
          const page = await app.firstWindow()
          recordLogs(app, page, options.onMainOutput)
          page.setDefaultTimeout(30_000)
          // Playwright's first Main evaluation reads global performance. Wait until the
          // protocol handler has initialized Undici, before Host loads the saved login.
          await page.waitForURL('dsh-app://app/', { waitUntil: 'commit' })
          if (options.models === 'product' || options.vendorOrigin || options.asyncProviders?.requireRegisteredImage) await stubSafeStorage(app)
          await app.evaluate(({ dialog }, expectHostExit) => {
            dialog.showMessageBox = async (first: unknown) => {
              if (expectHostExit && typeof first === 'object' && first !== null && 'type' in first && first.type === 'error') {
                // Keep the native recovery prompt open while Playwright inspects the renderer.
                return new Promise<never>(() => {})
              }
              return { response: 0, checkboxChecked: false }
            }
          }, options.expectHostExit === true)
          if (options.mediaImport) {
            const files = options.downloadFiles ?? [options.downloadFile ?? 'download.png']
            await app.evaluate(routeDownloads, files.map(file => join(home, file)))
          }
          if (models === 'product') {
            const welcome = () => app.windows().find(window => window.url().endsWith('/welcome.html'))
            await expect.poll(() => Boolean(welcome())).toBe(true)
            const onboarding = welcome()!
            await onboarding.locator('#api-key:visible, #skip-key:visible').waitFor()
            if (await onboarding.locator('#api-key').isVisible()) await onboarding.locator('#api-key').click()
            await onboarding.locator('#skip-key').click()
            await expect.poll(() => onboarding.isClosed()).toBe(true)
          }
          await waitForClientActivation(page).catch(async (error: unknown) => {
            await saveFailureScreenshot(page)
            throw error
          })
          return { app, page }
        } catch (error) {
          await app.close()
          throw error
        }
      }
      let current = await launch()
      // A timed-out test never returns to the catch below, so take its screenshot shortly before the limit.
      const beforeTimeout = setTimeout(() => { void saveFailureScreenshot(current.page) },
        Math.max(0, startedAt + test.info().timeout - 8_000 - Date.now()))
      try {
        // 常规回放等主会话选中，启动竞态用例直接操作。
        if (options.models !== 'product' && !options.immediateStartup) {
          await waitForInitialSession(current.page)
        }
        await run(workspace(current.page, home, providers.requests, providers.providerReplay, async (models, whileClosed) => {
          await current.app.close()
          await whileClosed?.()
          current = await launch(models)
          return current.page
        }, providers.env, async (width, height) => {
          await current.app.evaluate(({ BrowserWindow }, size) => {
            BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height)
          }, { width, height })
          await expect.poll(() => current.page.evaluate(() => window.innerWidth)).toBe(width)
        }, () => current.app))
      } catch (error) {
        await saveFailureScreenshot(current.page)
        throw error
      } finally {
        clearTimeout(beforeTimeout)
        await current.app.close()
      }
    } finally {
      await providers.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
