/** fake 与 SQLite 共用的 8 秒叠化样片。 */
import type { EditList } from '@hua/compose'
import { newMediaObjectId, newProjectId } from '@hua/ids'

/** @returns 具有独立项目和素材 ID 的 EDL。 */
export function project() {
  const video = newMediaObjectId()
  const audio = newMediaObjectId()
  const edl: EditList = {
    version: 1,
    clips: [
      { mediaId: video, inMs: 1000, outMs: 6000, audio: 'keep', dissolveMs: 1000 },
      { mediaId: video, inMs: 0, outMs: 4000, audio: 'mute', dissolveMs: 0 },
    ],
    tracks: [{ mediaId: audio, inMs: 0, outMs: 5000, atMs: 5000, gain: 0.8 }],
    captions: [{ startMs: 0, endMs: 8000, text: '样片' }],
    output: { size: '1920x1080', fps: 30, format: 'mp4' },
  }
  return { projectId: newProjectId(), video, audio, edl }
}
