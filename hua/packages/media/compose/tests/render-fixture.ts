/** 含项目权限、两种原件和 TSK 进度通道的执行夹具。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ComposeTaskIdSchema, type ComposeRenderOptions } from '@hua/compose'
import type { Ffmpeg } from '@hua/ffmpeg'
import type { LocalTaskProgress } from '@hua/gen-tasks'
import { newMediaObjectId, uuidv7 } from '@hua/ids'
import type { MediaObject } from '@hua/media-store'
import { onTestFinished, vi } from 'vitest'
import { project } from './fixture.ts'

/** @returns 独立工作目录，测试结束后连同原件一起移除。 */
export async function sandbox() {
  const home = await mkdtemp(join(tmpdir(), "hua-compose 中文,'[]-"))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  return home
}

/**
 * @param home - 已创建的隔离目录。
 * @param ffmpeg - 受管测试服务或故障注入替身。
 * @returns 5 秒有声视频与 4 秒无音轨视频叠化 1 秒的输入。
 */
export function sample(home: string, ffmpeg: Ffmpeg) {
  const { projectId, video, edl } = project()
  const first: MediaObject = {
    id: video, sha256: 'a'.repeat(64), width: 320, height: 180, hasAudio: true, durationMs: 6000,
    mime: 'video/mp4', fps: 24, status: 'ready', bytes: 100, purpose: 'upload', sourceKind: 'file',
  }
  const second = {
    ...first, id: newMediaObjectId(), sha256: 'b'.repeat(64), width: 180, height: 320, fps: 25, hasAudio: false, durationMs: 4000,
  }
  const objects = new Map([first, second].map(object => [object.id, object]))
  const options: ComposeRenderOptions = {
    workRoot: home, ffmpeg, availableBytes: () => 1024 ** 3,
    media(project, id) {
      const object = objects.get(id)
      if (project === projectId && object?.durationMs) {
        return { kind: object.mime.startsWith('audio/') ? 'audio' : 'video', durationMs: object.durationMs }
      }
      return undefined
    },
    mediaStore: {
      get: id => objects.get(id),
      pathFor: id => join(home, id + (objects.get(id)?.mime === 'audio/wav' ? '.wav' : '.mp4')),
    },
  }
  const controller = new AbortController()
  const execution = {
    projectId, taskId: ComposeTaskIdSchema.parse(uuidv7()), generation: 1, signal: controller.signal,
    reportProgress: vi.fn<(progress: LocalTaskProgress) => void>(),
  }
  return {
    options, execution, controller, first, second, objects,
    edl: { ...edl, tracks: [], captions: [], clips: [edl.clips[0]!, { ...edl.clips[1]!, mediaId: second.id, audio: 'keep' as const }] },
  }
}
