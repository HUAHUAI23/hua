/** Synthetic Ark HTTP replies. All identifiers and URLs are local fixture values. */

export const id = 'cgt-fixture-001'
export const baseUrl = 'https://ark.example.test/api/v3'
export const collection = baseUrl + '/contents/generations/tasks'
export const item = collection + '/' + id

export const queued = { id, status: 'queued' }
export const running = { id, status: 'running' }
export const cancelled = { id, status: 'cancelled' }
export const cancellation = [queued, {}, cancelled]

export const succeeded = {
  id, status: 'succeeded', updated_at: 1_800_000_000, execution_expires_after: 172800,
  content: {
    video_url: 'https://media.example.test/video.mp4',
    last_frame_url: 'https://media.example.test/end.jpg?x-expires=1800086300',
  },
  duration: 5, usage: { completion_tokens: 90, total_tokens: 100 },
}
export const rejected = {
  id, status: 'failed',
  error: { code: 'OutputVideoSensitiveContentDetected', message: 'private fixture text' },
}
export const successFlow = [{ id }, queued, running, succeeded]
export const moderationFlow = [{ id }, running, rejected]
export const frameRequest = {
  model: 'doubao-seedance-2-0-260128',
  content: [
    { type: 'text', text: '海上日出' },
    { type: 'image_url', image_url: { url: 'https://media.example.test/first_frame.jpg' }, role: 'first_frame' },
    { type: 'image_url', image_url: { url: 'https://media.example.test/last_frame.jpg' }, role: 'last_frame' },
  ],
  ratio: 'adaptive', resolution: '720p', duration: 5, return_last_frame: true, generate_audio: false,
}
