/** 通用生成服务、任务、连接和画布只消费厂商声明。 */
import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '../packages')
const scopes = [
  'generation/media-review',
  'generation/gen-tasks',
  'generation/generation-route',
  'generation/generation',
  'connections/connections',
  'model-catalog/model-catalog',
  'client/ui-canvas',
  'client/ui-settings-models',
  'canvas/flows',
]
// 对话协议、对话厂商目录和表单的对话格式名称不属于生成适配。按文件和整行匹配，每行只能出现一次。
const unrelated = new Map([
  ['connections/connections/src/llm-pricing.ts', [
    "'google-genai': 'google',",
    "'google-generative-ai': 'google',",
    "'gemini': 'google',",
    "'openai-completions': 'openai',",
    "'openai-responses': 'openai',",
  ]],
  ['connections/connections/src/llm.ts', [
    "case 'openai':",
    "case 'openai-compatible':",
    "case 'openai-completions': return 'openai-completions'",
    "case 'openai-responses': return 'openai-responses'",
    "case 'google':",
    "case 'google-genai':",
    "case 'google-generative-ai': return 'google-generative-ai'",
    "/** Keep API version paths on OpenAI and Google gateways. Anthropic adds its own /v1. */",
  ]],
  ['connections/connections/src/probe.ts', [
    "if (api === 'google-generative-ai') {",
    "case 'google-generative-ai':",
    "case 'openai-responses':",
  ]],
  ['model-catalog/model-catalog/src/vendors.ts', [
    "/** Chat services that speak the OpenAI format without being one of the named vendors. They have no official address. */",
    "id: 'openai',",
    "name: 'OpenAI',",
    "keyUrl: 'https://platform.openai.com/api-keys',",
    "llm: { format: 'openai-responses', relayFormat: 'openai-compatible', families: 'GPT', chatCatalog: 'openai' },",
    "id: 'google',",
    "name: 'Google AI Studio',",
    "keyUrl: 'https://aistudio.google.com/api-keys',",
    "llm: { format: 'google', families: 'Gemini', chatCatalog: 'google' },",
    "offers: { llm: { format: 'openai-compatible', families: 'DeepSeek', chatCatalog: 'deepseek' } },",
    "offers: { llm: { format: 'openai-compatible', families: 'Kimi', chatCatalog: 'moonshotai-cn' } },",
    "name: 'OpenAI compatible',",
    "llm: { format: 'openai-compatible', families: 'Qwen · GLM · Ollama …' },",
    "audio: { format: 'openai-compatible', families: 'TTS' },",
  ]],
  ['client/ui-settings-models/src/client/ConnectionDialog.tsx', [
    "placeholder=\"openai-compatible\"",
  ]],
  ['client/ui-settings-models/src/client/connection-dialog-domain.ts', [
    "'openai-compatible': 'OpenAI Chat Completions',",
    "'openai-responses': 'OpenAI Responses',",
    "google: 'Google Gemini',",
  ]],
])

/** @param path 包内相对路径。@param source 源码。@returns 厂商耦合出现的位置。 */
export function vendorReferences(path: string, source: string): string[] {
  const baseline = new Set(unrelated.get(path))
  return source.split('\n').flatMap((line, index) =>
    /火山|方舟|volcengine|volces\.com|doubao|seedance|seedream|openai|gpt-image|google|gemini|\bveo\b|veo-\d|\bimagen\b/iu.test(line) && !baseline.delete(line.trim()) ? [path + ':' + String(index + 1)] : [])
}

/** @returns 通用服务、任务、连接和路由中新增的厂商依赖。 */
export function checkReviewSources(): string[] {
  return scopes.flatMap(scope => globSync(scope + '/src/**/*.{ts,tsx,css}', { cwd: root }))
    .flatMap(file => vendorReferences(file.replaceAll('\\', '/'), readFileSync(resolve(root, file), 'utf8')))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const failures = checkReviewSources()
  if (failures.length) {
    console.error('请把厂商逻辑移至对应插件', ...failures)
    process.exitCode = 1
  }
}
