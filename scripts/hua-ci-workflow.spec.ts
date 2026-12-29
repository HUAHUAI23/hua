import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, matchesGlob, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import * as yaml from 'js-yaml'
import { describe, expect, it, onTestFinished } from 'vitest'

const root = resolve(import.meta.dirname, '..')
type RecordValue = Record<string, unknown>

function record(value: unknown, subject: string): RecordValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(subject + ' must be a mapping')
  }
  return value as RecordValue
}

function workflow(path: string): RecordValue {
  return record(yaml.load(readFileSync(resolve(root, path), 'utf8')), path)
}

function jobs(workflowValue: RecordValue): RecordValue {
  return record(workflowValue.jobs, 'workflow jobs')
}

function job(workflowValue: RecordValue, name: string): RecordValue {
  return record(jobs(workflowValue)[name], 'workflow job ' + name)
}

function steps(workflowValue: RecordValue, name: string): RecordValue[] {
  const value = job(workflowValue, name).steps
  if (!Array.isArray(value)) throw new TypeError('workflow job ' + name + ' steps must be a sequence')
  return value.map(step => record(step, 'workflow job ' + name + ' step'))
}

describe('Hua CI workflows', () => {
  it('runs changed-file tests and repository checks on Linux pull requests', () => {
    const ci = workflow('.github/workflows/hua-pr-checks.yml')
    const triggers = record(ci.on, 'Hua CI triggers')
    expect(triggers).toHaveProperty('pull_request')
    const build = job(ci, 'ci-build')
    expect(build['runs-on']).toBe('ubuntu-latest')
    expect(build.concurrency).toEqual({
      group: "${{ github.event_name == 'pull_request' && format('ci-{0}-build', github.event.pull_request.number) || format('ci-skipped-build-{0}', github.run_id) }}",
      'cancel-in-progress': true,
    })

    const buildCommands = steps(ci, 'ci-build').map(step => step.run).filter((run): run is string => typeof run === 'string')
    const buildText = buildCommands.join(' ')
    for (const script of ['build:artifacts', 'build:check', 'build:native-system', 'run lint', 'verify-']) {
      expect(buildText).toContain(script)
    }
    expect(buildText).not.toContain('--changed')
    const upload = steps(ci, 'ci-build').find(step => step.uses === 'actions/upload-artifact@v4')
    expect(upload).toBeDefined()
    const uploadConfig = record(upload?.with, 'build artifact settings')
    expect(uploadConfig.name).toBe('hua-ci-build-${{ github.run_id }}')
    expect(uploadConfig.overwrite).toBe(true)
    expect(uploadConfig.path).toBe('${{ runner.temp }}/hua-ci-build.tar.gz')
    expect(uploadConfig['compression-level']).toBe(0)
    expect(buildText).toContain('tar --create --gzip --file "$RUNNER_TEMP/hua-ci-build.tar.gz"')
    expect(buildText).toContain('source hua/scripts/engineer-env.sh CI >/dev/null')
    expect(build['timeout-minutes']).toBe(30)
    const packageFilesCheck = steps(ci, 'ci-build').find(step => step.name === 'Check Hua runtime package files')
    expect(packageFilesCheck?.run).toContain('source hua/scripts/engineer-env.sh CI >/dev/null && pnpm exec tsx hua/scripts/check-runtime-package-files.ts')
    expect(buildText.indexOf('check-runtime-package-files.ts')).toBeLessThan(buildText.indexOf('build:artifacts'))
    expect(steps(ci, 'ci-build').some(step => step.uses === 'actions/checkout@v4'
      && record(step.with, 'checkout settings')['fetch-depth'] === 0)).toBe(true)

    const tests = job(ci, 'test-changed-files')
    expect(tests.needs).toEqual(['ci-build', 'changes'])
    expect(tests['timeout-minutes']).toBe(20)
    expect(tests.strategy).toEqual({
      'fail-fast': false,
      'max-parallel': 3,
      matrix: { shard: [1, 2, 3] },
    })
    const testSteps = steps(ci, 'test-changed-files')
    expect(job(ci, 'changes').outputs).toMatchObject({ 'client-css': '${{ steps.detect.outputs.client-css }}' })
    expect(testSteps.find(step => step.name === 'Test client stylesheets')).toMatchObject({
      if: "matrix.shard == 1 && needs.changes.outputs.client-css == 'true'",
      run: 'source hua/scripts/engineer-env.sh CI >/dev/null && pnpm exec vitest run packages/client/ui-theme/tests/ --maxWorkers 2',
    })
    expect(job(ci, 'changes').outputs).toMatchObject({ 'client-browser': '${{ steps.detect.outputs.client-browser }}' })
    const changed = testSteps.find(step => step.name === 'Test changed files')
    expect(changed?.env).toMatchObject({ CLIENT_BROWSER: '${{ needs.changes.outputs.client-browser }}' })
    expect(changed?.run).toContain('if [[ "$CLIENT_BROWSER" == true ]]')
    expect(changed?.run).toContain('pnpm exec vitest run --config "$config" .browser.client.spec.ts --maxWorkers 2 --shard "${{ matrix.shard }}/3"')
    const testText = testSteps.map(step => step.run).filter((run): run is string => typeof run === 'string').join(' ')
    expect(testText).toContain('vitest run --config "$config" --changed "$PR_BASE_SHA"')
    expect(testText).toContain('--shard "${{ matrix.shard }}/3"')
    expect(testText).not.toContain('scripts/ci-workflow.spec.ts')
    expect(testText).toContain('--passWithNoTests')
    expect(testText).toContain('source hua/scripts/engineer-env.sh CI >/dev/null')
    expect(testSteps.some(step => step.uses === 'actions/download-artifact@v4')).toBe(true)
    expect(testText).toContain('tar --extract --gzip --file "$RUNNER_TEMP/hua-ci-build/hua-ci-build.tar.gz"')
    expect(testSteps.some(step => step.name === 'Verify restored vendored package imports')).toBe(true)
    expect(testText).not.toContain('build:artifacts')
    expect(testText).not.toContain('run lint')
  })

  it.skipIf(process.platform === 'win32')('archives every built output that later jobs restore, including the native package entry', () => {
    const archive = steps(workflow('.github/workflows/hua-pr-checks.yml'), 'ci-build')
      .find(step => step.name === 'Archive built workspace outputs')?.run
    if (typeof archive !== 'string') throw new TypeError('ci-build must run an archive script')
    const temp = mkdtempSync(resolve(tmpdir(), 'hua-ci-archive-'))
    onTestFinished(() => { rmSync(temp, { recursive: true, force: true }) })
    const outputs = [
      'apps/desktop/dist/main.js',
      'hua/packages/canvas/canvas/lib/index.js',
      'native/system/packages/entry/lib/flock.js',
      'native/system/packages/entry/lib/index.js',
      'native/system/packages/linux-x64/bin/landlock-run',
      'packages/session/session-persistence-jsonl/lib/index.js',
      'vendor/cordis/lib/index.js',
    ]
    const excluded = [
      'native/system/packages/entry/node_modules/dependency/lib/index.js',
      'native/system/packages/entry/src/index.ts',
      'packages/session/session-persistence-jsonl/node_modules/dependency/dist/index.js',
    ]
    const repo = resolve(temp, 'repo')
    for (const file of [...outputs, ...excluded]) {
      mkdirSync(dirname(resolve(repo, file)), { recursive: true })
      writeFileSync(resolve(repo, file), '')
    }
    const run = (command: string, args: string[]) => execFileSync(command, args, {
      cwd: repo, encoding: 'utf8', timeout: 5000, env: { PATH: process.env.PATH, RUNNER_TEMP: temp },
    })
    run('bash', ['-e', '-c', archive])
    const files = run('tar', ['--list', '--gzip', '--file', resolve(temp, 'hua-ci-build.tar.gz')])
      .split('\n').filter(path => path !== '' && !path.endsWith('/'))
    expect(files.sort()).toEqual(outputs)
  })

  it('checks generated files and Hua profile assembly independently of changed files', () => {
    const ci = workflow('.github/workflows/hua-pr-checks.yml')
    const check = steps(ci, 'ci-build').find(step => step.name === 'Check workspace consistency')
    expect(check).toBeDefined()
    expect(check?.if).toBeUndefined()
    expect(check?.['continue-on-error']).toBeUndefined()
    for (const command of [
      'pnpm run verify-client-catalog',
      'pnpm run verify-cordis-catalog',
      'pnpm run verify-tsconfig-paths',
      'pnpm exec vitest run',
      'scripts/gen-client-catalog.spec.ts',
      'scripts/gen-tsconfig-paths.spec.ts',
      // --changed does not select this spec for a workflow-only change.
      'scripts/hua-ci-workflow.spec.ts',
      // Event declarations are discovered at runtime, outside the --changed import graph.
      'scripts/persistence-schema.spec.ts',
      'scripts/persistence-epoch-header.spec.ts',
      // These two read the files they check, so --changed misses dependency and acceptance-helper changes.
      'scripts/gen-third-party-notices.spec.ts',
      'scripts/desktop-smoke-page-functions.spec.ts',
      'packages/boot/app-boot/tests/hua-profile-assembly.spec.ts',
      'packages/typert/generator/tests/cordis-catalog.spec.ts',
    ]) expect(check?.run).toContain(command)
  })

  it('lints the whole repository under a Go heap limit and reports memory use', () => {
    const lint = steps(workflow('.github/workflows/hua-pr-checks.yml'), 'ci-build').find(step => step.name === 'Lint')
    expect(lint?.env).toEqual({ GOMEMLIMIT: '10GiB' })
    expect(lint?.run).toContain('pnpm run lint\n')
    expect(lint?.run).toContain('lint memory: used=')
    expect(lint?.['continue-on-error']).toBeUndefined()
  })

  it('keeps ci as the aggregate check for build, changed-file shards, cloud API checks and desktop E2E', () => {
    const ci = workflow('.github/workflows/hua-pr-checks.yml')
    const summary = job(ci, 'ci')
    expect(summary.needs).toEqual(['ci-build', 'test-changed-files', 'changes', 'cloud-api', 'desktop-e2e'])
    expect(summary.if).toContain('always()')
    expect(steps(ci, 'ci')[0]?.env).toEqual({
      BUILD_RESULT: '${{ needs.ci-build.result }}',
      TEST_RESULT: '${{ needs.test-changed-files.result }}',
      CHANGES_RESULT: '${{ needs.changes.result }}',
      CLOUD_CHANGED: '${{ needs.changes.outputs.cloud-api }}',
      CLOUD_RESULT: '${{ needs.cloud-api.result }}',
      DESKTOP_CHANGED: '${{ needs.changes.outputs.desktop-e2e }}',
      DESKTOP_RESULT: '${{ needs.desktop-e2e.result }}',
    })
  })

  it.skipIf(process.platform === 'win32')('fails ci unless every required result succeeded', () => {
    const command = steps(workflow('.github/workflows/hua-pr-checks.yml'), 'ci')[0]?.run
    if (typeof command !== 'string') throw new TypeError('ci summary must run a script')
    const passing = {
      BUILD_RESULT: 'success', TEST_RESULT: 'success', CHANGES_RESULT: 'success',
      CLOUD_CHANGED: 'true', CLOUD_RESULT: 'success', DESKTOP_CHANGED: 'true', DESKTOP_RESULT: 'success',
    }
    const exitCode = (results: Partial<typeof passing>) => spawnSync('bash', ['-e', '-c', command], {
      env: { PATH: process.env.PATH, ...passing, ...results }, timeout: 5000,
    }).status
    expect(exitCode({})).toBe(0)
    expect(exitCode({ CLOUD_CHANGED: 'false', CLOUD_RESULT: 'skipped' })).toBe(0)
    expect(exitCode({ DESKTOP_CHANGED: 'false', DESKTOP_RESULT: 'skipped' })).toBe(0)
    for (const result of ['failure', 'cancelled', 'skipped']) {
      for (const key of ['BUILD_RESULT', 'TEST_RESULT', 'CHANGES_RESULT', 'CLOUD_RESULT', 'DESKTOP_RESULT'] as const) {
        expect(exitCode({ [key]: result }), key + '=' + result).toBe(1)
      }
    }
    expect(exitCode({ CLOUD_CHANGED: '', CLOUD_RESULT: 'skipped' })).toBe(1)
    expect(exitCode({ DESKTOP_CHANGED: '', DESKTOP_RESULT: 'skipped' })).toBe(1)
  })

  it.skipIf(process.platform === 'win32')('detects cloud API, desktop UI, client browser and CSS changes from the changed file list', () => {
    const detect = steps(workflow('.github/workflows/hua-pr-checks.yml'), 'changes').find(step => step.id === 'detect')?.run
    if (typeof detect !== 'string') throw new TypeError('changes must run a detect script')
    // Run against a real repository: Git quotes non-ASCII paths unless the script asks for raw ones.
    const temp = mkdtempSync(resolve(tmpdir(), 'hua-pr-changes-'))
    onTestFinished(() => { rmSync(temp, { recursive: true, force: true }) })
    const repo = resolve(temp, 'repo')
    const run = (command: string, args: string[], env: NodeJS.ProcessEnv = {}) => execFileSync(command, args, {
      cwd: repo, encoding: 'utf8', timeout: 5000,
      env: {
        PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com', ...env,
      },
    }).trim()
    mkdirSync(repo)
    run('git', ['init', '--quiet'])
    run('git', ['commit', '--quiet', '--allow-empty', '--message', 'base'])
    const base = run('git', ['rev-parse', 'HEAD'])
    const outputs = (file: string) => {
      run('git', ['checkout', '--quiet', '--detach', base])
      mkdirSync(dirname(resolve(repo, file)), { recursive: true })
      writeFileSync(resolve(repo, file), '')
      run('git', ['add', '--all'])
      run('git', ['commit', '--quiet', '--message', 'change'])
      return run('bash', ['-e', '-c', detect], { PR_BASE_SHA: base, RUNNER_TEMP: temp, GITHUB_OUTPUT: '/dev/null' }).split('\n')
    }
    expect(outputs('packages/client/ui-sidebar/src/client/SidebarRoot.module.css'))
      .toEqual(['cloud-api=false', 'desktop-e2e=true', 'client-css=true', 'client-browser=true'])
    expect(outputs('hua/packages/client/ui-canvas/src/client/画布.css'))
      .toEqual(['cloud-api=false', 'desktop-e2e=true', 'client-css=true', 'client-browser=true'])
    for (const file of [
      'hua/packages/client/ui-canvas/src/client/surface.tsx',
      'hua/packages/client/ui-cards/src/client/generate-image-card.tsx',
      'packages/client/ui-sidebar/src/client/Sidebar.tsx',
    ]) expect(outputs(file), file).toEqual(['cloud-api=false', 'desktop-e2e=true', 'client-css=false', 'client-browser=true'])
    for (const file of [
      'hua/packages/canvas/canvas/src/index.ts',
      'hua/packages/agent/presets/src/index.ts', 'hua/bundle/src/index.ts', 'hua/e2e/fixtures.ts', 'apps/desktop/src/main.ts',
      'hua/e2e/画布.electron.ts', 'apps/desktop/scripts/smoke-renderer.mjs',
    ]) expect(outputs(file), file).toEqual(['cloud-api=false', 'desktop-e2e=true', 'client-css=false', 'client-browser=false'])
    for (const file of ['hua/docs/STATUS.md', 'hua/packages/media/ffmpeg/README.md', 'apps/desktop/scripts/dev.ts']) {
      expect(outputs(file), file).toEqual(['cloud-api=false', 'desktop-e2e=false', 'client-css=false', 'client-browser=false'])
    }
    for (const file of ['cloud/api/src/index.ts', 'cloud/api/src/作品.ts']) {
      expect(outputs(file), file).toEqual(['cloud-api=true', 'desktop-e2e=false', 'client-css=false', 'client-browser=false'])
    }
  })

  it('runs sharded desktop E2E and Hua replay from the ci-build outputs when the desktop UI changed', () => {
    const ci = workflow('.github/workflows/hua-pr-checks.yml')
    const desktop = job(ci, 'desktop-e2e')
    expect(desktop).toMatchObject({
      needs: ['ci-build', 'changes'],
      if: "needs.changes.outputs.desktop-e2e == 'true'",
      // Ubuntu 26.04 system glib crashes sharp inside the Electron-run Desktop Host (#531).
      'runs-on': 'ubuntu-24.04',
      strategy: { 'fail-fast': false, matrix: { shard: [1, 2, 3, 4] } },
    })
    const desktopSteps = steps(ci, 'desktop-e2e')
    const text = desktopSteps.map(step => step.run).filter((run): run is string => typeof run === 'string').join(' ')
    expect(text).toContain('tar --extract --gzip --file "$RUNNER_TEMP/hua-ci-build/hua-ci-build.tar.gz"')
    expect(text).toContain('pnpm --filter @hua/e2e test --fully-parallel --shard "${{ matrix.shard }}/4"')
    expect(text).toContain('pnpm run test:snapshot --maxWorkers 2 hua/packages/')
    const browser = desktopSteps.findIndex(step => step.name === 'Install browser for Hua Web')
    expect(desktopSteps[browser]).toMatchObject({
      id: 'web-browser',
      if: "${{ !cancelled() && matrix.shard == 1 && steps.native-imports.outcome == 'success' }}",
    })
    expect(desktopSteps[browser + 1]).toMatchObject({
      name: 'Run Hua Web E2E tests',
      if: "${{ !cancelled() && matrix.shard == 1 && steps.native-imports.outcome == 'success' && steps.web-browser.outcome == 'success' }}",
    })
    expect(desktopSteps[browser + 1]?.run).toContain('test --config playwright.web.config.ts')
    expect(text).not.toMatch(/\bbuild:|\bpnpm (?:run )?build\b/)
    expect(JSON.stringify(desktop)).not.toContain('secrets.')
    for (const step of desktopSteps) expect(step).not.toHaveProperty('continue-on-error')
    // A missing native entry must fail the shard before any case starts and waits for its timeout.
    const imports = desktopSteps.findIndex(step => step.id === 'native-imports')
    expect(desktopSteps[imports - 1]?.name).toBe('Restore built workspace outputs')
    for (const entry of ['landlock-run', 'flock']) {
      expect(desktopSteps[imports]?.run).toContain("await import('@deepseek-ai/node-addon-system/" + entry + "')")
    }
    for (const step of desktopSteps.slice(imports + 1, -1)) {
      if (typeof step.if === 'string' && step.if.includes('cancelled()')) {
        expect(step.if, String(step.name)).toContain("steps.native-imports.outcome == 'success'")
      }
    }
    expect(desktopSteps.at(-1)).toMatchObject({
      if: 'failure()',
      with: { name: 'hua-e2e-results-${{ matrix.shard }}', path: 'hua/e2e/.results', 'include-hidden-files': true },
    })
  })

  it('prepares the command sandbox and Electron before each desktop shard runs its cases', () => {
    const desktopSteps = steps(workflow('.github/workflows/hua-pr-checks.yml'), 'desktop-e2e')
    const position = (command: string) => desktopSteps.findIndex(step => typeof step.run === 'string' && step.run.includes(command))
    const cases = position('pnpm --filter @hua/e2e test')
    // The 24.04 image ships no bwrap, and an Agent bash call refuses to run unconfined.
    const bubblewrap = position('bash scripts/prepare-ci-bubblewrap.sh')
    expect(bubblewrap).toBeGreaterThanOrEqual(0)
    expect(bubblewrap).toBeLessThan(cases)
    expect(desktopSteps[bubblewrap]).not.toHaveProperty('if')
    const electron = desktopSteps.findIndex(step => step.name === 'Prepare Electron sandbox and display')
    expect(electron).toBeGreaterThanOrEqual(0)
    expect(electron).toBeLessThan(cases)
  })

  // The step runs only on Linux; its stubs need POSIX executables.
  it.skipIf(process.platform === 'win32').each([
    { title: 'downloads Electron before setting the permissions of its chrome-sandbox', bundled: true },
    { title: 'fails before changing permissions when Electron has no chrome-sandbox', bundled: false },
  ])('$title', ({ bundled }) => {
    const step = steps(workflow('.github/workflows/hua-pr-checks.yml'), 'desktop-e2e')
      .find(({ name }) => name === 'Prepare Electron sandbox and display')
    const temp = mkdtempSync(resolve(tmpdir(), 'hua-electron-'))
    onTestFinished(() => { rmSync(temp, { recursive: true, force: true }) })
    // Like the real package, this one has no dist after install and downloads it, with output, on first load.
    const electron = resolve(temp, 'apps/desktop/node_modules/electron')
    mkdirSync(electron, { recursive: true })
    writeFileSync(resolve(electron, 'index.js'), `
      const { existsSync, mkdirSync, writeFileSync } = require('node:fs')
      const dist = require('node:path').join(__dirname, 'dist')
      if (!existsSync(dist)) {
        console.log('Downloading Electron binary...')
        mkdirSync(dist)
        if (${bundled}) writeFileSync(dist + '/chrome-sandbox', '')
      }
      module.exports = dist + '/electron'
    `)
    // Record privileged commands; chown and chmod fail on a missing file, as the real ones do.
    const bin = resolve(temp, 'bin')
    mkdirSync(bin)
    writeFileSync(resolve(bin, 'sudo'), `#!/bin/sh
      echo "$@" >> '${temp}/sudo.log'
      case "$1" in chown|chmod) test -f "$3" ;; esac
    `, { mode: 0o755 })
    const result = spawnSync('bash', ['-e', '-c', String(step?.run)], {
      cwd: temp, encoding: 'utf8', timeout: 10_000, env: { PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}` },
    })
    const permissions = readFileSync(resolve(temp, 'sudo.log'), 'utf8').split('\n').filter(line => /^ch(?:own|mod) /.test(line))
    const sandbox = resolve(realpathSync(electron), 'dist/chrome-sandbox')
    expect(result.status, result.stderr).toBe(bundled ? 0 : 1)
    expect(permissions).toEqual(bundled ? [`chown root:root ${sandbox}`, `chmod 4755 ${sandbox}`] : [])
  })

  it('runs full tests, replay, Electron smoke and desktop E2E only nightly or on demand', () => {
    const full = workflow('.github/workflows/hua-full-checks.yml')
    const triggers = record(full.on, 'full check triggers')
    expect(triggers).toEqual({ workflow_dispatch: null, schedule: [{ cron: '53 2 * * *' }] })
    expect(full).not.toHaveProperty('concurrency')
    // Ubuntu 26.04 system glib crashes sharp inside the Electron-run Desktop Host (#531).
    expect(job(full, 'full-checks')['runs-on']).toBe('ubuntu-24.04')
    const commands = steps(full, 'full-checks').map(step => step.run).filter((run): run is string => typeof run === 'string')
    const commandText = commands.join(' ')
    // Process-sandbox tests refuse to run unconfined; the 24.04 image ships no bwrap.
    const sandboxPrep = commands.findIndex(run => run.includes('bash scripts/prepare-ci-bubblewrap.sh'))
    expect(sandboxPrep).toBeGreaterThanOrEqual(0)
    expect(sandboxPrep).toBeLessThan(commands.findIndex(run => run.includes('pnpm run test --maxWorkers')))
    expect(commandText).toContain('pnpm run test --maxWorkers')
    expect(commandText).toContain('test:snapshot')
    expect(commandText).toContain('xvfb-run -a bash hua/scripts/ci-smoke-desktop.sh')
    expect(commandText).toContain('xvfb-run -a pnpm --filter @hua/e2e test')
    expect(commandText).not.toContain('--changed')
    const upload = steps(full, 'full-checks').find(step => step.uses === 'actions/upload-artifact@v4')
    expect(upload).toMatchObject({
      if: 'failure()',
      with: { name: 'hua-e2e-results', path: 'hua/e2e/.results', 'include-hidden-files': true },
    })
  })

  it('runs every full check after a successful build even when an earlier check failed', () => {
    const fullSteps = steps(workflow('.github/workflows/hua-full-checks.yml'), 'full-checks')
    const build = fullSteps.findIndex(step => step.id === 'build')
    expect(fullSteps[build]?.name).toBe('Build and check TypeScript')
    expect(fullSteps[build]?.run).toContain('build:native-system')
    // Steps up to the build keep the default success() condition, so a failed build runs no check.
    for (const step of fullSteps.slice(0, build + 1)) expect(step).not.toHaveProperty('if')
    const checks = fullSteps.slice(build + 1).filter(step => step.uses !== 'actions/upload-artifact@v4')
    expect(checks).toMatchObject([
      { name: 'Install Chromium for canvas browser tests' },
      { name: 'Test' },
      { name: 'Replay sessions' },
      { name: 'Prepare Electron sandbox and display' },
      { name: 'Smoke test Electron' },
      { name: 'Prepare pinned FFmpeg for media import' },
      { name: 'Run desktop E2E tests except the M2 demo' },
      { name: 'Run Hua Web E2E tests' },
      { name: 'Run M2 three-shot restart and version switch' },
      { uses: 'oven-sh/setup-bun@v2' },
      { name: 'Test desktop membership and billing against the isolated cloud' },
    ])
    expect(checks.find(step => step.name === 'Run Hua Web E2E tests')?.run).toContain('test --config playwright.web.config.ts')
    expect(checks.at(-1)?.run).toContain('xvfb-run -a bash hua/e2e/cloud/run.sh')
    for (const step of checks) expect(step.if).toBe("${{ !cancelled() && steps.build.outcome == 'success' }}")
    for (const step of fullSteps) expect(step).not.toHaveProperty('continue-on-error')
  })

  // The POSIX fixture treats D:/ as a synthetic path without touching a real drive.
  it.skipIf(process.platform === 'win32')('stops environment discovery at a Git Bash drive root that is its own parent', () => {
    const home = mkdtempSync(resolve(tmpdir(), 'hua-env-'))
    try {
      execFileSync('bash', ['-ec', `
        git() { if [[ "$1" == rev-parse ]]; then echo 'D:/a/hua/hua'; fi; }
        dirname() {
          case "$1" in
            D:/a|D:/) echo D:/ ;;
            *) command dirname "$1" ;;
          esac
        }
        source hua/scripts/engineer-env.sh CI >/dev/null
        [[ "$HUA_ENV_DIR" == "$HOME/.config/hua" ]]
      `], { cwd: root, env: { PATH: process.env.PATH, HOME: home, RUNNER_TEMP: home }, timeout: 5000 })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('keeps web releases off latest and marks only prerelease versions', () => {
    const command = steps(workflow('.github/workflows/hua-web-release.yml'), 'publish').find(step => step.name === 'Publish Hua Web')?.run
    if (typeof command !== 'string') throw new TypeError('web release must run a publish script')
    for (const version of ['1.2.3', '1.2.3-rc.1']) {
      const tag = 'hua-web-v' + version
      const args = execFileSync('bash', ['-e', '-c', 'gh() { printf "%s\\n" "$@"; }\n' + command], {
        env: { PATH: process.env.PATH, GITHUB_REF_NAME: tag, GITHUB_REPOSITORY: 'test/hua' },
        encoding: 'utf8', timeout: 5000,
      }).trim().split('\n')
      expect(args.slice(0, 3)).toEqual(['release', 'create', tag])
      expect(args).toContain('--latest=false')
      expect(args.includes('--prerelease')).toBe(version === '1.2.3-rc.1')
    }
  })

  it('builds each unsigned platform package on dispatch, nightly, and packaging changes', () => {
    const packages = workflow('.github/workflows/hua-desktop-packages.yml')
    const triggers = record(packages.on, 'desktop package triggers')
    expect(triggers).toHaveProperty('workflow_dispatch')
    expect(triggers).toHaveProperty('schedule')
    const pullRequest = record(triggers.pull_request, 'desktop package pull request trigger')
    const paths = pullRequest.paths
    if (!Array.isArray(paths) || !paths.every((pattern): pattern is string => typeof pattern === 'string')) {
      throw new TypeError('package paths must be a sequence of strings')
    }
    const triggersPackage = (file: string) => paths.some(pattern => matchesGlob(file, pattern))
    for (const file of [
      'apps/desktop/package.json', 'apps/desktop/electron-builder.config.mjs',
      'apps/desktop/config/macos-packaging/production.env.example',
      'apps/desktop/scripts/windows-sign.mjs', 'apps/desktop/scripts/package-target.ts',
      'apps/desktop/installer/drawing.nsh', '.github/workflows/hua-desktop-packages.yml', 'hua/scripts/engineer-env.sh',
      'hua/e2e/helpers/media.ts', 'hua/e2e/helpers/media-page.mjs',
    ]) expect(triggersPackage(file), file).toBe(true)
    for (const file of [
      'apps/desktop/src/index.ts', 'apps/desktop/scripts/dev.ts', 'apps/desktop-host/src/index.ts',
      'package.json', 'pnpm-lock.yaml', 'packages/bundle/index.ts', 'native/system/index.ts',
      'hua/brand/icon.png', 'hua/profiles/web.yml', 'hua/bundle/index.ts',
    ]) expect(triggersPackage(file), file).toBe(false)

    const strategy = record(job(packages, 'package').strategy, 'package strategy')
    const matrix = record(strategy.matrix, 'package matrix')
    const targets = matrix.include
    if (!Array.isArray(targets)) throw new TypeError('package matrix must include target rows')
    expect(targets).toEqual(expect.arrayContaining([
      expect.objectContaining({ target: 'mac-arm64', script: 'package:desktop:mac:arm64:unsigned' }),
      expect.objectContaining({ target: 'mac-x64', script: 'package:desktop:mac:x64:unsigned' }),
      expect.objectContaining({ target: 'win-x64', script: 'package:desktop:win:x64:unsigned' }),
    ]))

    const packageSteps = steps(packages, 'package')
    const run = packageSteps.find(step => step.name === 'Build and smoke test package')?.run
    const verify = packageSteps.find(step => step.name === 'Install and verify final package')
    const uploads = packageSteps.filter(step => step.uses === 'actions/upload-artifact@v4')
    const screenshotsUpload = uploads.find(step => record(step.with, 'screenshots upload').name === 'hua-acceptance-screenshots-${{ matrix.target }}')
    const installerUpload = uploads.find(step => record(step.with, 'installer upload').name === 'hua-unsigned-${{ matrix.target }}')
    expect(run).toContain('source hua/scripts/engineer-env.sh CI >/dev/null')
    expect(run).toContain('pnpm run "$PACKAGE_SCRIPT"')
    expect(verify).toMatchObject({ 'timeout-minutes': 20 })
    expect(screenshotsUpload).toMatchObject({ if: 'always()', with: { 'retention-days': 14, 'if-no-files-found': 'ignore' } })
    expect(installerUpload).toMatchObject({ if: '${{ !cancelled() }}', with: { 'retention-days': 14, 'if-no-files-found': 'ignore' } })
    expect(verify).not.toHaveProperty('continue-on-error')
  })

  it('installs pinned FFmpeg build tools only when no finished macOS build is cached', () => {
    const packageSteps = steps(workflow('.github/workflows/hua-desktop-packages.yml'), 'package')
    const index = (name: string) => packageSteps.findIndex(step => step.name === name)
    const restore = index('Restore FFmpeg downloads and finished macOS builds')
    const install = index('Install FFmpeg build tools')
    expect(restore).toBeGreaterThan(-1)
    expect(install).toBeGreaterThan(restore)
    expect(index('Build and smoke test package')).toBeGreaterThan(install)
    expect(packageSteps[install]).toMatchObject({
      if: "startsWith(matrix.target, 'mac-') && steps.ffmpeg-cache.outputs.cache-hit != 'true'", 'timeout-minutes': 5,
    })
    const { key } = record(packageSteps[restore]?.with, 'FFmpeg cache')
    for (const input of ['steps.electron.outputs.version', 'ffmpeg-lock.json', 'build-ffmpeg.sh',
      'install-ffmpeg-build-tools.sh', 'ffmpeg-build-requirements.txt']) expect(key).toContain(input)
    expect(JSON.stringify(packageSteps)).not.toContain('brew ')
  })

  it('checks both Electron and Desktop Host readiness and tears down the launcher', () => {
    const smoke = readFileSync(resolve(root, 'hua/scripts/ci-smoke-desktop.sh'), 'utf8')
    expect(smoke).toContain('start:desktop')
    expect(smoke).toContain("target.url === 'dsh-app://app/'")
    expect(smoke).toContain('DSH_DESKTOP_HOST_INSPECT_PORT')
    expect(smoke).toContain('#root > :not([data-dsh-boot])')
    expect(smoke).toContain('did not activate')
    expect(smoke).toContain('session-controller')
    expect(smoke).toContain('Electron or Desktop Host did not start')
    expect(smoke).toContain('kill -TERM -- "-$launcher"')
  })
})

describe('Hua review gate', () => {
  const ci = workflow('.github/workflows/hua-pr-checks.yml')
  const step = steps(ci, 'review-gate').find(s => s.uses === 'actions/github-script@v7')
  const script = record(step?.with, 'review-gate script').script
  const self = '/approve self\n已对照验收项，测试通过'
  const review = '/approve E3-test'

  async function gate(labels: string[], comments: string[], file = { filename: 'hua/docs/change.md' }, {
    user = 1, author = 1, removeError, committed = '2026-12-11T00:00:00Z',
  }: { user?: number | null; author?: number | null; removeError?: number; committed?: string } = {}) {
    const pr = {
      base: { ref: 'main', sha: 'base' },
      head: { sha: 'head' }, user: author === null ? null : { id: author }, changed_files: 1,
      body: 'Closes #42\r\nTask: TEST\r\nEngineer: E2-test\r\nReviewed-by: E3-test',
    }
    const issue = { title: '[TEST] 示例', labels: labels.map(name => ({ name })) }
    const changes: unknown[] = []
    const statuses: unknown[] = []
    const rest = {
      pulls: { get: () => ({ data: pr }), listFiles: [file] },
      issues: {
        get: () => ({ data: issue }),
        listComments: comments.map((body, i) => ({
          body, user: user === null ? null : { id: user }, created_at: `2026-12-1${i + 2}T00:00:00Z`,
        })),
        addLabels: (args: unknown) => changes.push(args),
        removeLabel: (args: unknown) => {
          changes.push(args)
          if (removeError) throw Object.assign(new Error('removeLabel'), { status: removeError })
        },
      },
      git: { getCommit: () => ({ data: { committer: { date: committed }, parents: [{ sha: 'parent' }] } }) },
      repos: { createCommitStatus: (args: unknown) => statuses.push(args) },
    }
    await runInNewContext(`(async () => {\n${script}\n})()`, {
      context: { repo: { owner: 'test', repo: 'hua' }, payload: { issue: { number: 51 } } },
      require: () => ({ readFileSync: (path: string) => readFileSync(resolve(root, path), 'utf8') }),
      github: { rest, paginate: (items: unknown[]) => items },
    })
    expect(statuses).toHaveLength(1)
    return { status: statuses[0], changes }
  }

  it('accepts a current author self-review only on an explicitly self-labelled issue', async () => {
    expect((await gate(['review/self'], [self])).status).toMatchObject({ state: 'success', description: 'self PR #51 issue #42' })
    for (const options of [{ user: 2 }, { user: null }, { author: null }, { user: null, author: null }]) {
      expect((await gate(['review/self'], [self], undefined, options)).status).toMatchObject({ state: 'failure' })
    }
    expect((await gate(['review/self'], [self, '/changes B0-test'])).status).toMatchObject({ state: 'failure' })
    for (const labels of [[], ['review/cross'], ['review/self', 'review/cross']]) {
      expect((await gate(labels, [self])).status).toMatchObject({ state: 'failure' })
      expect((await gate(labels, [review])).status).toMatchObject({ state: 'success' })
    }
  })

  it('requires fresh self-approval for a new single-parent commit but retains cross-review', async () => {
    const newCommit = { committed: '2026-12-12T12:00:00Z' }
    expect((await gate(['review/cross'], [review], undefined, newCommit)).status).toMatchObject({ state: 'success' })
    expect((await gate(['review/self'], [self], undefined, newCommit)).status).toMatchObject({ state: 'failure' })
    expect((await gate(['review/self'], [self, self], undefined, newCommit)).status).toMatchObject({ state: 'success' })
  })

  it('still reports cross-review status when another writer already removed the self label', async () => {
    const file = { filename: 'db/migration.sql' }
    const result = await gate(['review/self'], [self], file, { removeError: 404 })
    expect(result.status).toMatchObject({ state: 'failure' })
    expect(result.changes[0]).toMatchObject({ labels: ['review/cross'] })
    await expect(gate(['review/self'], [self], file, { removeError: 403 })).rejects.toThrow('removeLabel')
  })

  it('escalates migrations and protected paths, retaining the additional B0 approval for protected paths', async () => {
    const protectedFile = { filename: 'renamed.yml', previous_filename: '.github/workflows/ci.yml' }
    for (const file of [
      { filename: 'cloud/api/drizzle/0002_table.sql' }, { filename: 'hua/packages/x/src/migrations.ts' },
      { filename: 'hua/packages/x/src/index.ts', patch: '+db.exec("ALTER TABLE x ADD y TEXT")' }, protectedFile,
    ]) {
      const result = await gate(['review/self'], [self], file)
      expect(result.status).toMatchObject({ state: 'failure' })
      expect(result.changes).toMatchObject([
        { issue_number: 42, labels: ['review/cross'] }, { issue_number: 42, name: 'review/self' },
      ])
    }
    expect((await gate(['review/cross'], [review], protectedFile)).status).toMatchObject({ state: 'failure' })
    expect((await gate(['review/cross'], [review, '/approve B0-test'], protectedFile)).status).toMatchObject({ state: 'success' })
  })
})
