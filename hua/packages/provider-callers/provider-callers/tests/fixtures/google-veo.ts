/** 脱敏的 Veo REST 请求与响应，域名、操作名和媒体数据均为测试值。 */

export const baseUrl = 'https://genai.example.test/relay/'
export const model = 'veo-3.1-generate-preview'
export const name = `models/${model}/operations/op-001`
export const uri = 'https://genai.example.test/v1beta/files/video-001:download?alt=media'
export const image = { inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } }
export const frameRequest = {
  instances: [{ prompt: '清晨的湖面', image }],
  parameters: { aspectRatio: '9:16', durationSeconds: '6', personGeneration: 'allow_adult', resolution: '720p' },
}

export const submitted = { name }
export const pending = { name, done: false }
export const completed = {
  name, done: true,
  response: { generateVideoResponse: { generatedSamples: [{ video: { uri, mimeType: 'video/mp4' } }] } },
}
export const filtered = {
  name, done: true,
  response: { generateVideoResponse: { raiMediaFilteredCount: 1, raiMediaFilteredReasons: ['private moderation detail'] } },
}
export const denied = {
  error: { code: 403, status: 'PERMISSION_DENIED', message: 'private request details' },
}
export const cancelled = {
  name, done: true, error: { code: 1, status: 'CANCELLED', message: 'private cancellation detail' },
}
