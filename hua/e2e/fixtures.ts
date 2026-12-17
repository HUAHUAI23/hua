import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { replayImages } from './images.ts'
import { _electron, expect, type Page } from 'playwright/test'
import { prepareDevelopmentProject } from '../../apps/desktop/scripts/development-project.ts'
import { resolveDesktopDevelopmentTarget } from '../../apps/desktop/scripts/desktop-build-paths.mjs'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../../apps/desktop/src/host-protocol.ts'
import { startHuaMockLlmServer } from '../../apps/desktop/scripts/hua-mock-llm.ts'

interface ReplayOptions {
  llm?: typeof startHuaMockLlmServer
  beforeImage?: () => Promise<void>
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

/** Only loopback providers and per-run dummy keys are available to the test profile. */
export async function configureByok(home: string, options: ReplayOptions = {}) {
  const patch = join(home, 'providers.yml')
  const llmPatch = await readFile(join(root, 'hua/profiles/hua/mock.patch.yml'), 'utf8')
  await writeFile(patch, llmPatch + `
- id: workspace-controller
  config:
    documentsDirectory: ${JSON.stringify(join(home, 'Documents'))}
- id: hua-generation-route
  disabled: true
- id: hua-generation-openai-images
  disabled: true
- insert:
    - id: hua-image-replay
      name: ${JSON.stringify(join(import.meta.dirname, 'image-provider.mjs'))}
`)

  const apiKey = randomUUID()
  const llm = await (options.llm ?? startHuaMockLlmServer)({ apiKey, defaultReply: 'Hua mock reply' })
  const image = await replayImages(apiKey, options.beforeImage).catch(async error => {
    await llm.close()
    throw error
  })
  return {
    requests: image.requests,
    env: {
      HUA_MODEL_MODE: 'mock',
      HUA_MOCK_LLM_URL: llm.baseURL,
      HUA_MOCK_API_KEY: apiKey,
      HUA_DESKTOP_MODEL_PATCH: patch,
      HUA_MOCK_IMAGE_URL: image.endpoint,
    },
    close: () => Promise.all([llm.close(), image.close()]),
  }
}

function workspace(page: Page, home: string, requests: unknown[]) {
  return {
    page, home, requests,
    async openCanvas() {
      await page.getByText(/^(Canvas|画布)$/).first().click()
      await page.getByRole('button', { name: /^(New canvas|新建画布)$/ }).click()
      await expect(page.getByRole('heading', { name: /Untitled canvas|未命名画布/ })).toBeVisible()
    },
    async chat(text: string) {
      const input = page.getByPlaceholder(/Describe what you want to create|描述你想创作的内容/)
      await input.fill(text)
      await page.getByRole('button', { name: /^(Send|发送)$/ }).click()
    },
    async waitForNode(text: string) {
      const node = page.locator('.react-flow__node').filter({ hasText: text }).first()
      await expect(node).toBeVisible()
      return node
    },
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
        await run(workspace(page, home, providers.requests))
      } finally {
        await app.close()
      }
    } finally {
      await providers.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
