import assert from 'node:assert/strict'
import type { DatabaseSync } from 'node:sqlite'
import type { RecordedVideoRequest } from '../fixtures/async-providers.ts'

/** 画廊版本键中的输出索引从 0 开始，Agent 回复从 1 开始。 */
export function expectedVersionReply(nodeId: string, key: string | null): string {
  const version = /^task:(.+):(\d+)$/.exec(key ?? '')
  if (!version) throw new Error(`Invalid task version key: ${key}`)
  return `已感知到第 2 镜（${nodeId}）的当前生效版本已切换为：Task ${version[1]}, output ${Number(version[2]) + 1}。`
}

/** 按提交顺序，以前一镜任务的第一个输出视频查找下一镜应使用的尾帧。 */
export function assertShotContinuity(db: DatabaseSync, requests: readonly RecordedVideoRequest[]): void {
  const tailFrame = db.prepare(`
    SELECT m.id AS frameId FROM gen_tasks t
    JOIN gen_task_resources r ON r.task_id = t.id AND r.role = 'output' AND r.slot = 'default' AND r.ordinal = 0
    JOIN media_derivations d ON d.media_id = r.media_id AND d.kind = 'tail_frame' AND d.status = 'ready'
    JOIN media_objects m ON m.sha256 = d.output_sha256
    WHERE t.provider_task_id = ? AND t.status = 'succeeded'
  `)
  assert.equal(requests.length, 3)
  const firstFrames = requests.map(extractFirstFrameMediaId)
  assert.ok(firstFrames[0])
  for (const index of [1, 2]) {
    const previous = requests[index - 1]!
    const rows = tailFrame.all(previous.taskId)
    assert.equal(rows.length, 1, `Expected one tail frame for ${previous.taskId}`)
    assert.equal(firstFrames[index], rows[0]!.frameId, `Shot ${index + 1} must continue ${previous.taskId}`)
  }
  assert.equal(new Set(firstFrames).size, 3, 'Expected three distinct first frames')
}

function extractFirstFrameMediaId(request: RecordedVideoRequest): string | undefined {
  const content = request.body.content
  if (!Array.isArray(content)) return undefined
  for (const item of content) {
    if (typeof item !== 'object' || item === null) continue
    const entry = item as { type?: unknown; role?: unknown; image_url?: { url?: unknown } }
    if (entry.type === 'image_url' && entry.role === 'first_frame' && typeof entry.image_url?.url === 'string') {
      const match = /\/inputs\/([^/?#]+)$/.exec(entry.image_url.url)
      if (match?.[1]) return decodeURIComponent(match[1])
    }
  }
  return undefined
}
