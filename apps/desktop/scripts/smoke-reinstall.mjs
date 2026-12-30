/** Exercise a same-version reinstall with an existing workspace and canvas conversation. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { configureByok } from '../../../hua/e2e/fixtures.ts'
import { smokeRenderer } from './smoke-renderer.mjs'

const BUDGET_MS = 180_000
const FIRST_NODE = '海边灯塔的清晨'
const SECOND_NODE = '守塔人的故事'
const VISIBLE = { state: 'visible', timeout: 20_000 }

/** Change just the device number while the Host is stopped, then check the same registration after restart. */
function simulateRemount(home, sessionId) {
  const file = join(home, 'dsh', 'storages', 'workspace.json')
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  const data = read()
  const id = data.global.defaultWorkspaceId
  const workspace = data.tables.workspaces[id]
  if (!sessionId || !workspace?.sessionIds.includes(sessionId)) throw new Error('desktop acceptance: canvas session missing from default workspace')
  const { path, directoryKey } = workspace
  if (!/^\d+:\d+:-?\d+$/u.test(directoryKey)) throw new Error('desktop acceptance: missing workspace directory identity')
  workspace.directoryKey = directoryKey.replace(/^\d+/u, device => device === '1' ? '2' : '1')
  writeFileSync(file, JSON.stringify(data))
  return () => {
    const restored = read().tables.workspaces[id]
    if (restored?.path !== path || restored.directoryKey !== directoryKey || !restored.sessionIds.includes(sessionId)) {
      throw new Error('desktop acceptance: original workspace path and device were not recovered after reinstall')
    }
  }
}

async function checkMessage(page, node) {
  const chat = page.locator('main aside')
  await chat.getByText(`在画布上添加文本节点「${node}」`, { exact: true }).waitFor(VISIBLE)
  await chat.getByText(`已在画布上添加文本节点「${node}」。`, { exact: true }).waitFor(VISIBLE)
  await page.locator('main .react-flow__node').filter({ hasText: node }).waitFor(VISIBLE)
}

async function sendMessage(page, node, index) {
  const chat = page.locator('main aside')
  const input = chat.locator('[data-composer-input][contenteditable=true]')
  await input.fill(`在画布上添加文本节点「${node}」`, { timeout: 15_000 })
  await chat.getByRole('button', { name: /^(Send message|发送消息)$/u }).click({ timeout: 15_000 })
  await checkMessage(page, node)
  await chat.getByRole('button', { name: /^(Completed in|已完成)/u }).nth(index).waitFor(VISIBLE)
}

/**
 * @param {string} executable Installed application executable.
 * @param {string} home New directory shared by both launches.
 * @param {string} screenshots Acceptance artifact directory.
 * @param {() => void} reinstall Install the same package over the existing application.
 */
export async function verifyReinstallation(executable, home, screenshots, reinstall) {
  const start = Date.now()
  mkdirSync(home)
  const replay = await configureByok(home)
  const launch = (stage, options) => smokeRenderer(executable, {
    home, imageReplayEnv: replay.env, requireNormalExit: true,
    diagnosticDirectory: join(screenshots, 'diagnostics', stage),
    timeoutMs: BUDGET_MS - (Date.now() - start),
    ...options,
  })
  try {
    let title
    let sessionId
    await launch('before-reinstall', {
      workspaceAction: async page => {
        await sendMessage(page, FIRST_NODE, 0)
        sessionId = await page.locator('main [data-conversation-session]').getAttribute('data-conversation-session')
        title = await page.locator('main header h1').innerText()
        await page.screenshot({ path: join(screenshots, 'before-reinstall-chat.png') })
      },
    })
    if (!title) throw new Error('desktop acceptance: missing original canvas title')
    const verifyWorkspace = simulateRemount(home, sessionId)
    reinstall()
    await launch('after-reinstall', {
      reopenCanvasTitle: title,
      screenshotPath: join(screenshots, 'after-reinstall-home.png'),
      editorScreenshotPath: join(screenshots, 'after-reinstall-editor.png'),
      workspaceAction: async page => {
        await checkMessage(page, FIRST_NODE)
        if (await page.locator('main [data-conversation-session]').getAttribute('data-conversation-session') !== sessionId) {
          throw new Error('desktop acceptance: opened a different conversation after reinstall')
        }
        await sendMessage(page, SECOND_NODE, 1)
        await page.screenshot({ path: join(screenshots, 'after-reinstall-chat.png') })
      },
    })
    verifyWorkspace()
  } finally {
    await replay.close()
  }
  const elapsed = Date.now() - start
  if (elapsed > BUDGET_MS) throw new Error(`desktop acceptance: reinstall took ${elapsed}ms, exceeding ${BUDGET_MS}ms`)
  console.log(`desktop acceptance: reopened the original canvas and continued its conversation after reinstall in ${elapsed}ms`)
}
