/** 中转路径规则，按 mina provider-endpoints.ts 的操作与占位符约定。 */
export type EndpointOperation = 'imageGeneration' | 'imageEdit' | 'videoCreate' | 'videoQuery'
export type ProviderEndpoints = Partial<Record<EndpointOperation, string>>

/** 路径以连接地址为基准。root 仅补空前缀，suffix 仅在前缀末尾缺少时补齐。 */
export interface EndpointRules {
  readonly defaults: ProviderEndpoints
  readonly root?: string
  readonly suffix?: string
  readonly queryBefore?: string
  readonly cancelSuffix?: string
  readonly imageByPrefix?: Readonly<Record<string, string>>
}

/** @param rules 厂商为这项用途声明的路径。
 * @returns 允许配置的操作，按表单顺序排列。
 */
export function endpointOperations(rules: EndpointRules | undefined): readonly EndpointOperation[] {
  return (['imageGeneration', 'imageEdit', 'videoCreate', 'videoQuery'] as const).filter(key => rules?.defaults[key])
}

/** @param rules 厂商的查询路径规则。
 * @param path 提交路径。
 * @returns 同一接口下的查询路径，无法推断时留空。
 */
export function suggestedQueryEndpoint(rules: EndpointRules | undefined, path: string): string {
  const create = path.trim().replace(/\/+$/, '')
  if (!rules?.queryBefore) return create ? `${create}/{id}` : ''
  const index = create.indexOf(rules.queryBefore)
  return index > 0 ? `${create.slice(0, index)}/{id}` : ''
}

/** @param allowed 当前厂商允许的操作。恢复时只校验路径语法，待插件就绪后再核对操作。
 * @param paths 去除空白后的路径。
 * @returns 首个错误对应的提示键。
 */
export function endpointIssue(allowed: readonly EndpointOperation[], paths: ProviderEndpoints) {
  for (const [operation, path] of Object.entries(paths)) {
    if (!allowed.some(key => key === operation)) return 'errorEndpointOperation'
    if (path.length > 2000 || !/^\/(?!\/)[^?#\s\\\p{Cc}]*$/u.test(path)
      || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/iu.test(path)) return 'errorEndpointPath'
    const query = operation === 'videoQuery'
    const tokens = query ? /\{(?:model|id)\}/gu : /\{model\}/gu
    if (/[{}]/u.test(path.replace(tokens, ''))) return 'errorEndpointToken'
    if (query && !path.includes('{id}')) return 'errorEndpointId'
  }
  if (Boolean(paths.videoCreate) !== Boolean(paths.videoQuery)) return 'errorEndpointPair'
  return undefined
}

/** @param template 已校验的中转路径。
 * @param model 上游模型名。
 * @param id 上游任务标识，操作名中的斜线保留。
 * @returns 展开占位符并按路径段编码的请求路径。
 */
export function expandEndpointTemplate(template: string, model: string, id?: string): string {
  return template.replace(/\{(model|id)\}/gu, (_, name: string) => {
    const value = name === 'model' ? model : id
    if (!value || /(?:^|\/)\.{1,2}(?:\/|$)/u.test(value)) throw new Error('Invalid endpoint parameter')
    return value.split('/').map(encodeURIComponent).join('/')
  })
}
