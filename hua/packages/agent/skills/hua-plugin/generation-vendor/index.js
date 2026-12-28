/** 示例服务接收 POST /images、POST /videos，以 GET /videos/:id 查询已受理的视频。 */

export const inject = ['connections', 'generation']
const format = 'river-v1'
const baseUrl = 'http://127.0.0.1:9234/v1'

async function request(context, path, body) {
  const response = await context.transport.request(context.baseUrl + path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': context.submissionToken },
    body: JSON.stringify(body),
  } : { method: 'GET' })
  if (!response.ok) throw new Error('生成服务请求失败')
  return response.json()
}

function result(data, kind) {
  // 返回下载地址即可。媒体库独立下载，CDN 不会收到连接凭据。
  if (typeof data.url !== 'string' || new URL(data.url).protocol !== 'https:') throw new Error('未收到有效的结果地址')
  const usage = kind === 'image' ? { images: 1 } : { durationSeconds: data.seconds }
  return { status: 'succeeded', outputs: [{ url: data.url }], usage }
}

function model(kind) {
  const video = kind === 'video'
  const key = video ? 'video/river/motion' : 'image/river/still'
  const spec = {
    key, kind, apiFormats: [format], displayName: video ? 'Motion' : 'Still',
    capabilities: {
      outputKind: kind, maxOutputs: 1, maxInputImages: 2,
      ...(video ? { supportsFirstFrame: true, supportsLastFrame: true } : { supportsReferenceImages: true }),
    },
    paramsSchema: z => z.strictObject({
      prompt: z.string().trim().min(1), ratio: z.enum(['16:9', '9:16']).default('16:9'),
    }),
    prepareConfig: ({ params, media }) => ({ ...params, media }),
    parseConfig: config => config,
    collectInputResources: config => config.media,
    getTaskMode: () => video ? 'async' : 'sync',
    getPricingInput: () => ({}),
  }
  const caller = {
    format, key,
    async start(task, context) {
      const inputs = await Promise.all(task.media.map(async item => ({
        role: item.role, url: await context.resolveMedia(item, context.signal),
      })))
      const data = await request(context, video ? '/videos' : '/images', {
        prompt: task.config.prompt, ratio: task.config.ratio, inputs,
      })
      if (!video) return result(data, kind)
      if (typeof data.id !== 'string' || !data.id) throw new Error('未收到任务号')
      return { status: 'running', providerTaskId: data.id }
    },
    async poll(_task, context) {
      const providerTaskId = context.providerTaskId
      const data = await request(context, '/videos/' + encodeURIComponent(providerTaskId))
      if (data.id !== providerTaskId) throw new Error('任务号不符')
      if (data.status === 'running' || data.status === 'failed') return { providerTaskId, status: data.status }
      if (data.status !== 'succeeded' || !Number.isFinite(data.seconds) || data.seconds <= 0) throw new Error('无效的视频回执')
      return { ...result(data, kind), providerTaskId }
    },
  }
  return { spec, callers: [caller] }
}

export function apply(ctx) {
  ctx.effect(() => ctx.connections.registerGenerationVendor({
    id: 'river', name: 'River', icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAACXBIWXMAAAsTAAALEwEAmpwYAAAEnElEQVR4nO1bX2hbVRg/b06oPuyeZN0qDMRWFBz4KOjDXvwDgk/+e9oQsecmdlh09kWETamum0xfqs1WECxO0OGctczlnFzaSf93003aatOsa91s1pa161KbZMkn3+0atja5ub25yUma+4MfBJKc8/u+c7/vfB/cjxCT2FrX8SD1iNcVVRyjTPQrjF+nKo9RVYBc8piuZUWTjzL+mvLGbw8Qu0C9/hpF5a2KKiLyjTVH1KowcZzWnq22bPhD9d33U1UcoYzHZRuUy9NBVd60c4+2ZWOnXnu2mqr8knwDbHNED32rc7s545n/yZX4li3aZjI+5Vb5rqwnr2xG4+9ygsujVaY1fucebYui8t+li8w7+SDmt/Wnr4oj8sUVhgoTB+413uuvKe1sv1EH8MV7QkFReatsUYUnb05VeKVU5Nj3FIhbesWI5a1sMfLof5Xotb10IbLIWwg2EWXsgB5MgDPyhcihooow3v/RsnUAE8ukGITIJJEtQDaJbAGySWQLKHkHuDwCXjg8CIfaQ9DxxwwMXV6AsekIXJi4Ce0XrsPhX0Lw0tHzUOkNbC4HVO3ToOG7v+DK7BKYwexiDJraQ1CzvyuvBlW/1wX7T4zqxM95ccCLnw1BMBwBK4hEb8MxbQoeazhnu/GPN5yDybn/Unvh52xOIBt93A/+GITbiSTkirnFGLx5/E/bjN9Rp0FfcH7dPu+fGLXHAW5PAL7u+gfsxunzYXjUhrDIpM02B7R2ZjY+kUyC/9Is1LeNwPNNA/DUgR49Mb7TNgKnBsOwHEsYOmHmZhT2+i5aNv7jU8G06167sQw1doRAfdtIRvE9Yzfg6YO9hv/HeD96ZgLml+KGjjg5MJ1V8N3c5g1AM7+Sdq1oPAHPHRrIugbJ9gM8UVwsHT4/M6GHhlnBmJB+6J82dMLCUhy++HVCT2hGa+1u7If+8fUxv4p93wyb0kSMvsTT+Hd+Oe0GH54cs/zI7m25qD/2RkCnY35499tRPZye+ahPPwy83rThOUga5OGWwKRpLcToS0wg6YD5wKrxq8TE99NQGOwGXrF4W+XNAX3Bedj+tn1VHV6FeCXmingiCR98//eG9yfZYnZtYZEtNq0Qk6QvMKUXSVYweu2WHiZW9iZ2l5a5EHPOpz+HsuaHVYyHI/oNhUXQpmqGtnkDermNzsBEOBBagOGrizB4eUFfs/H0ODxr4orLqwOqnGYoYilenWboDpxm6A6cZgicZigFpxkCpxlKwWmGLMJphlQbK8FqpxkSTjNE89j9lXQzRDcJSdm/IKGU/SsyrNxfkmLcJ1+INH5FcMamCIRIoUsVLxOXR6vA10Zliyk00WaXR6tYeVkaB4zKzgHct3ZGqAhG4ArGqFv1P7xmYII3FYGwApF/knZkhuJ0lXRxeWf3I3Ud96WdG3J5tErKxGQRiMwPmbi6tZZXGU6OuVW+C6erNqHxk26v/wliBpV1XS6F8U7pou1jd8ZxuUzAOMHpqhKvEaKU8caMMW8Gel5QeXMpOWJFK29Zd9XlApdHq8AZG6yfKeO9OGxQJK10VNfCeC9l4ktaK15JVXgm8D+pmbWNUPfijgAAAABJRU5ErkJggg==',
    keyUrl: 'https://river.example/keys',
    offers: {
      image: { format, baseUrl, families: 'Still' },
      video: { format, baseUrl, families: 'Motion' },
    },
    models: [model('image'), model('video')],
  }))
}
