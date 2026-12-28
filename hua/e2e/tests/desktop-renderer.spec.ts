/** Run final-package UI acceptance against the desktop artifacts restored in PR checks. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'playwright/test'
import { smokeRenderer } from '../../../apps/desktop/scripts/smoke-renderer.mjs'
import { desktopProject } from '../fixtures.ts'

test('desktop package smoke checks branding, General settings and the canvas editor', async ({}, info) => {
  test.setTimeout(300_000)
  const directory = info.outputPath('acceptance')
  await mkdir(directory, { recursive: true })
  const home = await mkdtemp(join(tmpdir(), 'hua-renderer-'))
  try {
    const { desktop, executablePath, projectDir } = desktopProject(home)
    await smokeRenderer(executablePath, {
      home,
      developmentApp: desktop,
      imageReplayEnv: {
        DSH_DESKTOP_DSH_DIR: projectDir,
        DSH_DESKTOP_PRIMARY_RUNTIME_DIR: join(home, 'primary-runtime'),
        HUA_DESKTOP_PROFILE_DIR: join(home, 'profiles/hua'),
      },
      brandScreenshotDirectory: directory,
      diagnosticDirectory: join(directory, 'diagnostics'),
      screenshotPath: join(directory, 'canvas-home.png'),
      editorScreenshotPath: join(directory, 'canvas-editor.png'),
    })
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
})
