import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const packageRoot = join(import.meta.dir, '..')
const lockDir = join(packageRoot, 'src', '.paraglide-compile.lock')
const lockOwnerFile = join(lockDir, 'owner.json')
const retryDelayMs = 100
const staleLockMs = 600_000
const legacyLockGraceMs = 5_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type LockOwner = {
  pid: number
  createdAt: number
}

const processExists = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }

  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const readLockOwner = async (): Promise<LockOwner | undefined> => {
  try {
    const raw = await readFile(lockOwnerFile, 'utf8')
    const owner = JSON.parse(raw) as Partial<LockOwner>
    if (typeof owner.pid === 'number' && typeof owner.createdAt === 'number') {
      return owner as LockOwner
    }
  } catch {
    return undefined
  }

  return undefined
}

const shouldRemoveExistingLock = async (): Promise<boolean> => {
  const owner = await readLockOwner()
  if (owner) {
    return !processExists(owner.pid) || Date.now() - owner.createdAt > staleLockMs
  }

  const stats = await stat(lockDir).catch(() => undefined)
  return stats ? Date.now() - stats.mtimeMs > legacyLockGraceMs : false
}

const releaseLock = async (): Promise<void> => {
  await rm(lockDir, { recursive: true, force: true }).catch(() => undefined)
}

const acquireLock = async (): Promise<void> => {
  while (true) {
    try {
      await mkdir(lockDir)
      await writeFile(lockOwnerFile, `${JSON.stringify({ pid: process.pid, createdAt: Date.now() })}\n`)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') {
        throw error
      }
      if (await shouldRemoveExistingLock()) {
        await releaseLock()
      }
      await sleep(retryDelayMs)
    }
  }
}

const runParaglide = async (): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        'x',
        'paraglide-js',
        'compile',
        '--project',
        './project.inlang',
        '--outdir',
        './src/paraglide',
        '--emit-ts-declarations',
        '--output-structure',
        'locale-modules',
        '--strategy',
        'baseLocale',
        '--is-server',
        'typeof window === "undefined"',
      ],
      {
        cwd: packageRoot,
        stdio: 'inherit',
      },
    )
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) {
        resolve()
        return
      }
      reject(new Error(`paraglide-js compile exited with code ${code ?? 'unknown'}`))
    })
  })

await acquireLock()
try {
  await runParaglide()
} finally {
  await releaseLock()
}
