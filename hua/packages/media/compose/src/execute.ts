/** CMP 的本地任务执行器。MED 规范化文件与拼接画面仅在本次执行期间有效。 */
import { isAbsolute } from 'node:path'
import type { Ffmpeg } from '@hua/ffmpeg'
import { LocalTaskError, type LocalTask, type LocalTaskExecution, type LocalTaskOutcome } from '@hua/gen-tasks'
import type { SqliteSession } from '@hua/db'
import { NormalizedVideoFiles, normalizeRecipe } from '@hua/media-derive'
import { MediaError, type MediaStoreHost } from '@hua/media-store'
import { ComposeError, type ComposeErrorCode, type Stage } from './contract.ts'
import { outputDimensions, type Cut, type EditList } from './edl.ts'
import { joinPictures } from './join.ts'
import { mixAudio } from './mix.ts'
import { muxOutput, type ComposeOutputProbe } from './mux.ts'
import type { ComposeExecutor } from './persistent.ts'
import { preflightCompose, resolveComposeConfig, type ComposePreflightOptions } from './preflight.ts'
import { createWorkspace, removeWorkspace, runInWorkspace } from './workspace.ts'
import { burnSubtitles } from './subtitle.ts'

/** Host 为执行器提供项目预检、原件定位和私有临时目录所在卷的实时空间。 */
export interface ComposeRenderOptions extends Omit<ComposePreflightOptions, 'signal'> {
  readonly ffmpeg: Ffmpeg
  readonly mediaStore: Pick<MediaStoreHost, 'get' | 'pathFor'>
  readonly workRoot: string
  /** Host 监听 TSK 提交事件时，成功导入的文件由该监听器释放。 */
  readonly retainUntilSettled?: (attempt: Pick<LocalTaskExecution, 'taskId' | 'generation'>) => void
  readonly availableBytes: () => number | Promise<number>
}

/** 下游导入期间可用的 Host 文件，output 已完成 H.264/AAC 封装及导入前探测核验。 */
export interface ComposePictures {
  readonly directory: string
  readonly video: string
  readonly audio: string
  readonly output: string
  readonly probe: ComposeOutputProbe
  readonly normalized: readonly string[]
}

function sourceFor(store: ComposeRenderOptions['mediaStore'], clip: Cut, itemIndex: number) {
  const object = store.get(clip.mediaId)
  if (!object || object.status !== 'ready' || !object.mime.startsWith('video/')
    || !object.width || !object.height || !object.durationMs || object.hasAudio === null) {
    throw new ComposeError('HUA_COMPOSE_MEDIA_UNAVAILABLE', { stage: 'transcode', itemIndex })
  }
  return {
    sha256: object.sha256, width: object.width, height: object.height,
    durationMs: object.durationMs, hasAudio: object.hasAudio,
  }
}

function audioSourceFor(store: ComposeRenderOptions['mediaStore'], mediaId: EditList['tracks'][number]['mediaId'], itemIndex: number) {
  const object = store.get(mediaId)
  if (!object || object.status !== 'ready' || !object.mime.startsWith('audio/') || !object.durationMs) {
    throw new ComposeError('HUA_COMPOSE_MEDIA_UNAVAILABLE', { stage: 'mix', itemIndex })
  }
  return store.pathFor(mediaId)
}

function failureCode(cause: unknown, stage: Stage): ComposeErrorCode {
  if (cause instanceof ComposeError) return cause.code
  if (cause instanceof Error && 'code' in cause && (cause.code === 'ENOSPC' || cause.code === 'HUA_FFMPEG_NO_SPACE')) return 'HUA_COMPOSE_NO_SPACE'
  if (cause instanceof MediaError && cause.reason === 'ENOSPC') return 'HUA_COMPOSE_NO_SPACE'
  if (stage === 'import') return 'HUA_COMPOSE_IMPORT_FAILED'
  if (cause instanceof MediaError) return 'HUA_COMPOSE_MEDIA_UNAVAILABLE'
  if (cause instanceof DOMException && cause.name === 'TimeoutError') return 'HUA_COMPOSE_TIMEOUT'
  return 'HUA_COMPOSE_RENDER_FAILED'
}

/**
 * 复查入队条件，依次完成规范化、画面拼接、混音、字幕烧录与 MP4 封装探测，等待后续阶段结束后移除临时目录。
 * @param options - 与入队共用的预检条件以及 Host 本地服务。
 * @param finish - 导入与终态结算阶段，返回交给 TSK 裁决的结果。
 * @returns 可交给 providePersistentCompose 的执行器。
 */
export function createComposeExecutor(options: ComposeRenderOptions,
  finish: (execution: LocalTaskExecution, edl: EditList, pictures: ComposePictures) => Promise<LocalTaskOutcome>): ComposeExecutor {
  const { workRoot, mediaStore, ffmpeg } = options
  if (!isAbsolute(workRoot) || /^[/\\]{2}/.test(workRoot)) throw new RangeError('Expected an absolute local compose directory')
  const config = resolveComposeConfig(options.config)
  return {
    async run(execution, edl) {
      const { projectId, signal } = execution
      let stage: Stage = 'check'
      let itemIndex: number | undefined
      try {
        signal.throwIfAborted()
        const directory = await createWorkspace(workRoot, execution)
        let retained = false
        try {
          const outcome = await runInWorkspace(directory, render)
          if (outcome.status === 'succeeded' && options.retainUntilSettled) {
            options.retainUntilSettled(execution)
            retained = true
          }
          return outcome
        } finally {
          if (!retained) await removeWorkspace(workRoot, execution)
        }

        async function render(): Promise<LocalTaskOutcome> {
          await preflightCompose({ ...options, config, signal }, projectId, edl)
          signal.throwIfAborted()
          execution.reportProgress({ stage, completed: 1, total: 1 })
          stage = 'transcode'
          const total = edl.clips.length
          execution.reportProgress({ stage, completed: 0, total })
          const size = outputDimensions(edl.output.size)
          const normalized: string[] = []
          const cache = new Map<string, string>()
          for (const [index, clip] of edl.clips.entries()) {
            signal.throwIfAborted()
            itemIndex = index
            const source = sourceFor(mediaStore, clip, index)
            const { inMs, outMs, audio } = clip
            const recipe = normalizeRecipe(source, { crop: { inMs, outMs }, audio, size })
            let path = cache.get(recipe.paramsHash)
            if (!path) {
              const files = new NormalizedVideoFiles(directory, recipe)
              const output = await files.generate(ffmpeg, mediaStore.pathFor(clip.mediaId), source, signal)
              path = output.path
              cache.set(recipe.paramsHash, path)
            }
            signal.throwIfAborted()
            normalized.push(path)
            execution.reportProgress({ stage, completed: normalized.length, total })
          }
          itemIndex = undefined
          stage = 'join'
          const joined = await joinPictures(ffmpeg, execution, edl, normalized, directory, config.videoBitrate)
          signal.throwIfAborted()
          stage = 'mix'
          const trackPaths = edl.tracks.map((track, index) => audioSourceFor(mediaStore, track.mediaId, index))
          const audio = await mixAudio({ ffmpeg, execution, edl, normalized, trackPaths, directory, bitrate: config.audioBitrate })
          signal.throwIfAborted()
          stage = 'subtitle'
          const video = await burnSubtitles({
            ffmpeg, execution, edl, video: joined, directory, bitrate: config.videoBitrate,
          })
          signal.throwIfAborted()
          stage = 'mux'
          const muxed = await muxOutput({ ffmpeg, execution, edl, video, audio, directory })
          signal.throwIfAborted()
          stage = 'import'
          execution.reportProgress({ stage, completed: 0, total: 1 })
          const outcome = await finish(execution, edl, {
            directory, video, audio, output: muxed.path, probe: muxed.probe, normalized,
          })
          if (outcome.status === 'succeeded') {
            execution.reportProgress({ stage, completed: 1, total: 1 })
          }
          return outcome
        }
      } catch (cause) {
        if (cause instanceof LocalTaskError) throw cause
        if (signal.aborted) return { status: 'cancelled' }
        if (cause instanceof ComposeError) {
          stage = cause.stage ?? stage
          itemIndex = cause.itemIndex ?? itemIndex
        }
        return { status: 'failed', error: { code: failureCode(cause, stage), stage, ...(itemIndex === undefined ? {} : { itemIndex }) } }
      }
    },
  }
}

/** 将已核验的成片导入 MED，并在 TSK 成功终态事务中写入输出引用。 */
export function createPersistentComposeExecutor(options: ComposeRenderOptions, mediaStore: Pick<MediaStoreHost, 'importFile' | 'ref'>): ComposeExecutor {
  const render = createComposeExecutor(options, async (execution, _edl, pictures) => {
    execution.signal.throwIfAborted()
    const output = await mediaStore.importFile(pictures.output, { purpose: 'compose_output', signal: execution.signal })
    execution.signal.throwIfAborted()
    return { status: 'succeeded', outputMediaId: output.id }
  })
  return { ...render, onSettled: createComposeResultSettlement(mediaStore) }
}

/** 在 TSK 成功终态事务中持久化输出 ID，并登记 MED 结果引用。 */
export function createComposeResultSettlement(mediaStore: Pick<MediaStoreHost, 'ref'>): NonNullable<ComposeExecutor['onSettled']> {
  return (db: SqliteSession, task: LocalTask) => {
    if (task.status !== 'succeeded') return
    const result = db.run(`UPDATE compose_jobs SET output_media_id=?, updated_at=?
      WHERE task_id=? AND output_media_id IS NULL`, [task.outputMediaId, Date.now(), task.taskId])
    if (Number(result.changes) !== 1) throw new ComposeError('HUA_COMPOSE_PERSISTENCE_FAILED')
    mediaStore.ref(task.outputMediaId, { kind: 'compose_job', id: task.taskId, role: 'output' }, db)
  }
}
