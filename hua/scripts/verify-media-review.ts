/** 通用备案代码不得按某个厂商、模型或引用协议选择实现。 */
import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '../packages')
const scopes = ['generation/media-review', 'generation/gen-tasks', 'generation/generation-route', 'generation/generation', 'connections/connections']
const unrelated = new Map([
  ['generation/gen-tasks/src/media.ts', ["const seedream = validated.model.startsWith('image/volcengine/')"]],
  ['generation/generation/src/index.ts', [
    "if (process.env.HUA_MODEL_MODE === 'real' && model.startsWith('video/volcengine/doubao-seedance-')) {",
    "throw new InputMediaError('Seedance 参考视频只接受公网 HTTPS 地址，无法内联本机视频。请移除参考视频或改用图片。', 'HUA_GEN_REFERENCE_VIDEO_REQUIRES_HTTPS')",
  ]],
  ['connections/connections/src/endpoints.ts', ["if (format !== 'volcengine-ark' && format !== 'google-genai') return []"]],
  ['connections/connections/src/probe.ts', [
    '/** Provider error codes for an exhausted account, as sent by OpenAI, Volcengine, Anthropic and common relays. */',
    "const LISTING_MEDIA_FORMATS = ['openai-images', 'volcengine-ark']",
  ]],
])

/** @param path 包内相对路径。@param source 源码。@returns 厂商耦合出现的位置。 */
export function vendorReferences(path: string, source: string): string[] {
  const baseline = new Set(unrelated.get(path))
  return source.split('\n').flatMap((line, index) =>
    /火山|volcengine|volces\.com|seedance/iu.test(line) && !baseline.delete(line.trim()) ? [path + ':' + String(index + 1)] : [])
}

/** @returns 通用服务、任务、连接和路由中新增的厂商依赖。 */
export function checkReviewSources(): string[] {
  return scopes.flatMap(scope => globSync(scope + '/src/**/*.ts', { cwd: root }))
    .flatMap(file => vendorReferences(file.replaceAll('\\', '/'), readFileSync(resolve(root, file), 'utf8')))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const failures = checkReviewSources()
  if (failures.length) {
    console.error('请把厂商逻辑移至备案适配器', ...failures)
    process.exitCode = 1
  }
}
