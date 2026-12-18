/** 确定性的单链 JSON 输出解析与可选字段空值还原。模型容错留给有限修复循环。 */
import type { ShotId } from '@hua/contracts'
import { z } from 'zod'
import type { ChainDiagnostic, ChainErrorCode } from './errors.ts'

/**
 * 输出校验产生的单条问题，区分可持久化的安全诊断字段与仅用于模型修复的原文详情。
 * `path` 与 `message` 会经 `formatChainOutputDiagnostic` 写入业务表，不得包含动态键名、密钥或临时签名链接；
 * `repairPath` 与 `repairMessage` 仅用于构造单轮修复提示，不会落库。
 */
export interface ChainOutputIssue {
  readonly code: string
  readonly message: string
  readonly path?: string
  readonly repairMessage?: string
  readonly repairPath?: string
  readonly shotId?: ShotId
}

/**
 * 共享输出解析结果：
 * - `ok: true` 表示输出可用，可携带非阻塞提示；
 * - `format` 与 `semantic` 允许进入有限修复循环；
 * - `unrepairable` 禁止修复，直接按指定错误码或 `HUA_CHAIN_OUTPUT_INVALID` 终止。
 */
export type ChainOutputParseResult<T> =
  | { readonly ok: true; readonly value: T; readonly diagnostics?: readonly ChainOutputIssue[] }
  | { readonly ok: false; readonly kind: 'format' | 'semantic'; readonly issues: readonly [ChainOutputIssue, ...ChainOutputIssue[]] }
  | {
    readonly ok: false
    readonly kind: 'unrepairable'
    readonly errorCode?: ChainErrorCode
    readonly issues: readonly [ChainOutputIssue, ...ChainOutputIssue[]]
  }

/** 确定性的输出协议解析器，所有模型容错只走共享修复循环。 */
export type ChainOutputParser<T> = (raw: string) => ChainOutputParseResult<T>

const MAX_DIAGNOSTIC_MESSAGE_CHARS = 500
const EDGE_NOISE = /^[\s\u200B\u200C\u200D\u2060\uFEFF]+|[\s\u200B\u200C\u200D\u2060\uFEFF]+$/g
const SINGLE_JSON_FENCE = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i

type JsonSchemaObject = Readonly<Record<string, unknown>>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveJsonPointer(pointer: string, root: JsonSchemaObject): JsonSchemaObject | undefined {
  if (!pointer.startsWith('#/')) return undefined
  let current: unknown = root
  for (const rawPart of pointer.slice(2).split('/')) {
    if (!isRecord(current)) return undefined
    const part = rawPart.replace(/~1/g, '/').replace(/~0/g, '~')
    if (!Object.hasOwn(current, part)) return undefined
    current = current[part]
  }
  return isRecord(current) ? current : undefined
}

function resolveSchemaRef(schema: JsonSchemaObject, root: JsonSchemaObject): JsonSchemaObject | undefined {
  let current = schema
  const seen = new Set<string>()
  while (typeof current.$ref === 'string') {
    if (seen.has(current.$ref)) return undefined
    seen.add(current.$ref)
    const target = resolveJsonPointer(current.$ref, root)
    if (!target) return undefined
    current = target
  }
  return current
}

function unionBranches(schema: JsonSchemaObject): readonly JsonSchemaObject[] | undefined {
  const raw = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : undefined
  if (!raw?.length) return undefined
  const branches = raw.filter(isRecord)
  return branches.length ? branches : undefined
}

function rejectsNull(schema: unknown, root: JsonSchemaObject, seen = new Set<JsonSchemaObject>()): boolean {
  if (schema === false) return true
  if (!isRecord(schema) || schema.nullable === true) return false
  if (seen.has(schema)) return false
  seen.add(schema)
  if (typeof schema.$ref === 'string') {
    const target = resolveJsonPointer(schema.$ref, root)
    return target ? rejectsNull(target, root, seen) : false
  }
  if ('const' in schema && schema.const !== null) return true
  if (Array.isArray(schema.enum) && !schema.enum.includes(null)) return true
  if (typeof schema.type === 'string' && schema.type !== 'null') return true
  if (Array.isArray(schema.type) && schema.type.length > 0 && !schema.type.includes('null')) return true
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0 && schema.oneOf.every(item => rejectsNull(item, root, new Set(seen)))) return true
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0 && schema.anyOf.every(item => rejectsNull(item, root, new Set(seen)))) return true
  if (Array.isArray(schema.allOf) && schema.allOf.some(item => rejectsNull(item, root, new Set(seen)))) return true
  if (isRecord(schema.not) && (schema.not.type === 'null' || ('const' in schema.not && schema.not.const === null))) {
    return true
  }
  return false
}

function isObjectBranch(branch: JsonSchemaObject): boolean {
  return isRecord(branch.properties) || branch.type === 'object'
}

function isArrayBranch(branch: JsonSchemaObject): boolean {
  return branch.type === 'array' || isRecord(branch.items) || Array.isArray(branch.prefixItems)
}

function requiredKeys(schema: JsonSchemaObject): readonly string[] {
  return Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === 'string') : []
}

function jsonTypeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function matchesJsonType(value: unknown, expected: string): boolean {
  if (expected === 'integer') return typeof value === 'number' && Number.isInteger(value)
  return jsonTypeOf(value) === expected
}

function acceptsType(
  schema: unknown,
  target: 'object' | 'array',
  root: JsonSchemaObject,
  seen = new Set<JsonSchemaObject>(),
): boolean {
  if (schema === false) return false
  if (!isRecord(schema)) return true
  if (seen.has(schema)) return true
  seen.add(schema)
  if (typeof schema.$ref === 'string') {
    const resolved = resolveJsonPointer(schema.$ref, root)
    return resolved ? acceptsType(resolved, target, root, seen) : true
  }
  if ('const' in schema) return target === 'array' ? Array.isArray(schema.const) : isRecord(schema.const)
  if (Array.isArray(schema.enum)) {
    return schema.enum.some(item => target === 'array' ? Array.isArray(item) : isRecord(item))
  }
  if (typeof schema.type === 'string') return schema.type === target
  if (Array.isArray(schema.type) && schema.type.length > 0) return schema.type.includes(target)
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return schema.oneOf.some(branch => acceptsType(branch, target, root, new Set(seen)))
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return schema.anyOf.some(branch => acceptsType(branch, target, root, new Set(seen)))
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    return schema.allOf.every(branch => acceptsType(branch, target, root, new Set(seen)))
  }
  return true
}

function valueFitsSchema(
  value: unknown,
  schema: unknown,
  root: JsonSchemaObject,
  seen = new Set<JsonSchemaObject>(),
): boolean {
  if (schema === false) return false
  if (!isRecord(schema)) return true
  if (seen.has(schema)) return true
  seen.add(schema)
  if (typeof schema.$ref === 'string') {
    const resolved = resolveJsonPointer(schema.$ref, root)
    return resolved ? valueFitsSchema(value, resolved, root, seen) : true
  }
  if (value === null) return !rejectsNull(schema, root, new Set(seen))
  if ('const' in schema && value !== schema.const) return false
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false
  if (typeof schema.type === 'string' && !matchesJsonType(value, schema.type)) return false
  if (
    Array.isArray(schema.type)
    && schema.type.length > 0
    && !schema.type.some(item => typeof item === 'string' && matchesJsonType(value, item))
  ) {
    return false
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return schema.oneOf.some(branch => valueFitsSchema(value, branch, root, new Set(seen)))
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return schema.anyOf.some(branch => valueFitsSchema(value, branch, root, new Set(seen)))
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    return schema.allOf.every(branch => valueFitsSchema(value, branch, root, new Set(seen)))
  }
  return true
}

function canBranchFitObject(
  value: Record<string, unknown>,
  branch: JsonSchemaObject,
  root: JsonSchemaObject,
  seen = new Set<JsonSchemaObject>(),
): boolean {
  const resolved = resolveSchemaRef(branch, root)
  if (!resolved || seen.has(resolved)) return true
  if (!acceptsType(resolved, 'object', root)) return false
  const nextSeen = new Set(seen)
  nextSeen.add(resolved)
  const nested = unionBranches(resolved)
  if (nested) return nested.some(item => canBranchFitObject(value, item, root, nextSeen))
  if (!isObjectBranch(resolved)) return true
  const properties = isRecord(resolved.properties) ? resolved.properties : {}
  const required = requiredKeys(resolved)
  const closed = resolved.additionalProperties === false
  const entries = Object.entries(value)
  if (closed && entries.some(([key]) => !Object.hasOwn(properties, key))) return false
  for (const [key, item] of entries) {
    if (item === null) continue
    const keySchema = Object.hasOwn(properties, key) ? properties[key] : resolved.additionalProperties
    if (keySchema !== undefined && !valueFitsSchema(item, keySchema, root)) return false
  }
  // 区分键缺失与“必填但允许为 null”：仅在必填键缺失或必填字段明确拒绝 null 时排除该分支。
  for (const key of required) {
    if (!Object.hasOwn(value, key)) return false
    if (value[key] === null) {
      const keySchema = Object.hasOwn(properties, key)
        ? properties[key]
        : (closed ? false : resolved.additionalProperties)
      if (rejectsNull(keySchema, root)) return false
    }
  }
  return true
}

function branchFor(
  value: unknown,
  branches: readonly JsonSchemaObject[],
  root: JsonSchemaObject,
): JsonSchemaObject | undefined {
  if (Array.isArray(value)) {
    const arrays = branches.filter(branch => acceptsType(branch, 'array', root))
    if (arrays.length !== 1) return undefined
    const target = arrays[0]
    const resolved = target ? resolveSchemaRef(target, root) : undefined
    return resolved && (isArrayBranch(resolved) || unionBranches(resolved)) ? resolved : undefined
  }
  if (!isRecord(value)) return undefined
  const fitting = branches.filter(branch => canBranchFitObject(value, branch, root))
  if (fitting.length !== 1) return undefined
  const target = fitting[0]
  const resolved = target ? resolveSchemaRef(target, root) : undefined
  return resolved && (isObjectBranch(resolved) || unionBranches(resolved)) ? resolved : undefined
}

/**
 * 仅剥离外层传输包装（首尾空白、零宽/BOM 标记与单个 JSON 代码块围栏），不猜测缺失内容，也不改动字符串值。
 * @param raw - 模型返回的原始文本。
 * @returns 剥离单个外层围栏后的文本。
 */
export function unwrapJsonFence(raw: string): string {
  const text = raw.replace(EDGE_NOISE, '')
  return SINGLE_JSON_FENCE.exec(text)?.[1] ?? text
}

function restoreOptionalJsonFieldsAt(
  value: unknown,
  shape: unknown,
  root: JsonSchemaObject,
  seen = new Set<JsonSchemaObject>(),
): unknown {
  if (!isRecord(shape) || value === null || typeof value !== 'object') return value
  const resolved = resolveSchemaRef(shape, root)
  if (!resolved || seen.has(resolved)) return value
  const nextSeen = new Set(seen)
  nextSeen.add(resolved)
  const branches = unionBranches(resolved)
  if (branches) {
    const branch = branchFor(value, branches, root)
    return branch ? restoreOptionalJsonFieldsAt(value, branch, root, nextSeen) : value
  }
  if (Array.isArray(value)) {
    if (Array.isArray(resolved.prefixItems)) {
      const prefixItems = resolved.prefixItems
      return value.map((item, index) => {
        const itemSchema: unknown = index < prefixItems.length ? prefixItems[index] : resolved.items
        return restoreOptionalJsonFieldsAt(item, itemSchema, root)
      })
    }
    return isRecord(resolved.items) ? value.map(item => restoreOptionalJsonFieldsAt(item, resolved.items, root)) : value
  }
  if (!isRecord(value)) return value
  const properties = isRecord(resolved.properties) ? resolved.properties : undefined
  const additional = isRecord(resolved.additionalProperties) ? resolved.additionalProperties : undefined
  if (!properties && !additional) return value
  const propertyMap = properties ?? {}
  const required = requiredKeys(resolved)
  const closed = resolved.additionalProperties === false
  return Object.fromEntries(Object.entries(value)
    .filter(([key, item]) => item !== null || (Object.hasOwn(propertyMap, key)
      ? !rejectsNull(propertyMap[key], root) || required.includes(key)
      : !closed && !(additional && rejectsNull(additional, root))))
    .map(([key, item]) => [
      key,
      restoreOptionalJsonFieldsAt(item, Object.hasOwn(propertyMap, key) ? propertyMap[key] : additional, root),
    ]))
}

/**
 * 严格 JSON Schema 下模型常将省略的可选字段写成 `null`；此函数仅在确认可选字段 schema 拒绝 `null` 时将其还原为缺省。
 * 必填字段、可空字段、未声明类型限制的宽松字段与无法唯一归属的联合分支原样保留，交由后续校验处理。
 * @param value - JSON.parse 得到的原始值。
 * @param shape - 对应的 JSON Schema 对象。
 * @returns 仅移除可安全还原的 `null` 可选键后的值。
 */
export function restoreOptionalJsonFields(value: unknown, shape: unknown): unknown {
  return restoreOptionalJsonFieldsAt(value, shape, isRecord(shape) ? shape : {})
}

function expandSchemaNodes(schemas: readonly JsonSchemaObject[], root: JsonSchemaObject): readonly JsonSchemaObject[] {
  const result: JsonSchemaObject[] = []
  const visited = new Set<JsonSchemaObject>()
  const stack = [...schemas]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node || visited.has(node)) continue
    visited.add(node)
    result.push(node)
    if (typeof node.$ref === 'string') {
      const target = resolveJsonPointer(node.$ref, root)
      if (target) stack.push(target)
    }
    for (const key of ['oneOf', 'anyOf', 'allOf'] as const) {
      const list = node[key]
      if (Array.isArray(list)) {
        for (const item of list) {
          if (isRecord(item)) stack.push(item)
        }
      }
    }
  }
  return result
}

function formatRawPath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return '$'
  return path.map(segment => typeof segment === 'symbol' ? '<symbol>' : String(segment)).join('.') || '$'
}

function safeSchemaPath(path: readonly PropertyKey[], rootSchema: JsonSchemaObject | null): string {
  if (path.length === 0) return '$'
  let current: readonly JsonSchemaObject[] = rootSchema ? [rootSchema] : []
  const segments: string[] = []
  for (const segment of path) {
    if (typeof segment === 'number' && Number.isSafeInteger(segment) && segment >= 0) {
      segments.push(String(segment))
      if (rootSchema && current.length > 0) {
        const expanded = expandSchemaNodes(current, rootSchema)
        const next: JsonSchemaObject[] = []
        for (const node of expanded) {
          if (Array.isArray(node.prefixItems) && segment < node.prefixItems.length) {
            const tupleItem: unknown = node.prefixItems[segment]
            if (isRecord(tupleItem)) next.push(tupleItem)
          } else if (isRecord(node.items)) {
            next.push(node.items)
          }
        }
        current = next
      }
      continue
    }
    if (typeof segment === 'string' && rootSchema && current.length > 0) {
      const expanded = expandSchemaNodes(current, rootSchema)
      const matched: JsonSchemaObject[] = []
      let declared = false
      for (const node of expanded) {
        if (isRecord(node.properties) && Object.hasOwn(node.properties, segment)) {
          declared = true
          const prop = node.properties[segment]
          if (isRecord(prop)) matched.push(prop)
        }
      }
      if (declared) {
        segments.push(segment)
        current = matched
        continue
      }
      segments.push('<key>')
      const dynamic: JsonSchemaObject[] = []
      for (const node of expanded) {
        if (isRecord(node.additionalProperties)) dynamic.push(node.additionalProperties)
        if (isRecord(node.patternProperties)) {
          for (const patternSchema of Object.values(node.patternProperties)) {
            if (isRecord(patternSchema)) dynamic.push(patternSchema)
          }
        }
      }
      current = dynamic
      continue
    }
    segments.push('<key>')
    current = []
  }
  return segments.join('.') || '$'
}

function controlledSchemaMessage(code: string): string {
  switch (code) {
    case 'unrecognized_keys':
      return '输出包含未允许的字段。'
    case 'invalid_type':
      return '输出字段类型不符合协议要求。'
    case 'invalid_value':
      return '输出字段取值不在协议允许范围内。'
    case 'invalid_format':
      return '输出字段格式不符合协议要求。'
    case 'too_small':
    case 'too_big':
    case 'not_multiple_of':
      return '输出字段长度或数值超出协议允许范围。'
    case 'invalid_union':
      return '输出不符合协议允许的任一结构分支。'
    case 'invalid_key':
      return '输出包含不符合协议要求的键名。'
    case 'invalid_element':
      return '输出集合元素不符合协议要求。'
    case 'custom':
      return '输出未通过结构校验规则。'
    default:
      return '输出结构不符合协议要求。'
  }
}

/**
 * 解析单段 JSON 文本。截断、尾逗号、夹杂说明文字或多个代码块均判为格式错误。
 * 原始解析异常仅放入 `repairMessage` 供单轮修复使用，可持久化 `message` 保持受控文案。
 * @param raw - 模型返回的原始文本。
 * @returns 解析出的 JSON 值或格式错误诊断。
 */
export function parseJsonValue(raw: string): ChainOutputParseResult<unknown> {
  try {
    return { ok: true, value: JSON.parse(unwrapJsonFence(raw)) }
  } catch (error) {
    const repairMessage = error instanceof Error && error.message.trim() ? error.message.trim() : 'Invalid JSON.'
    return {
      ok: false,
      kind: 'format',
      issues: [{
        code: 'JSON_SYNTAX',
        path: '$',
        message: '输出不是合法的单段 JSON。',
        repairMessage,
      }],
    }
  }
}

function toJsonSchemaOrNull(schema: z.ZodType): Record<string, unknown> | null {
  try {
    // 品牌 ID 等字段含 transform，必须按输入态导出 JSON Schema 以便还原可选 null 字段。
    const converted = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' })
    return isRecord(converted) ? converted : null
  } catch (error) {
    void error
    return null
  }
}

/**
 * 将输出校验条目归一化为可持久化的 `ChainDiagnostic`，仅使用安全定位路径和受控文案，忽略 `repairPath` 与 `repairMessage`。
 * @param issue - 解析或语义校验产出的单条问题。
 * @returns 可写入终态记录的诊断对象。
 */
export function formatChainOutputDiagnostic(issue: ChainOutputIssue): ChainDiagnostic {
  const prefix = issue.path && !issue.message.startsWith(`${issue.path}:`) ? `${issue.path}: ` : ''
  const message = `${prefix}${issue.message}`.trim().slice(0, MAX_DIAGNOSTIC_MESSAGE_CHARS) || issue.code
  return { code: issue.code, message, ...(issue.shotId && { shotId: issue.shotId }) }
}

/**
 * 构造共享 JSON 协议解析器：先做语法与 Zod 结构校验（必要时还原可选 `null` 字段），再执行可选语义校验。
 * @param schema - 约束输出结构的 Zod schema。
 * @returns 确定性的 `ChainOutputParser`。
 */
export function jsonOutputParser<Schema extends z.ZodType>(schema: Schema): ChainOutputParser<z.infer<Schema>>
/**
 * 构造带领域语义校验的共享 JSON 协议解析器。
 * @param schema - 约束输出结构的 Zod schema。
 * @param validate - 领域语义校验器，用于区分可纠正语义错误（semantic）与不可修复错误（unrepairable）。
 * @returns 确定性的 `ChainOutputParser`。
 */
export function jsonOutputParser<Schema extends z.ZodType, Output>(
  schema: Schema,
  validate: (value: z.infer<Schema>) => ChainOutputParseResult<Output>,
): ChainOutputParser<Output>
export function jsonOutputParser<Schema extends z.ZodType, Output>(
  schema: Schema,
  validate?: (value: z.infer<Schema>) => ChainOutputParseResult<Output>,
): ChainOutputParser<Output | z.infer<Schema>> {
  let cachedJsonSchema: Record<string, unknown> | null | undefined
  return (raw: string): ChainOutputParseResult<Output | z.infer<Schema>> => {
    const json = parseJsonValue(raw)
    if (!json.ok) return json
    let result = schema.safeParse(json.value)
    if (!result.success) {
      if (cachedJsonSchema === undefined) cachedJsonSchema = toJsonSchemaOrNull(schema)
      if (cachedJsonSchema) result = schema.safeParse(restoreOptionalJsonFields(json.value, cachedJsonSchema))
    }
    if (!result.success) {
      const mapped: ChainOutputIssue[] = result.error.issues.map(issue => {
        const path = safeSchemaPath(issue.path, cachedJsonSchema ?? null)
        const rawPath = formatRawPath(issue.path)
        const repairMessage = issue.message.trim() || undefined
        return {
          code: 'SCHEMA_INVALID',
          path,
          message: controlledSchemaMessage(issue.code),
          ...(rawPath !== path && { repairPath: rawPath }),
          ...(repairMessage && { repairMessage }),
        }
      })
      const [first, ...rest] = mapped
      return {
        ok: false,
        kind: 'format',
        issues: first ? [first, ...rest] : [{ code: 'SCHEMA_INVALID', path: '$', message: '输出结构不符合协议要求。' }],
      }
    }
    if (validate) return validate(result.data)
    return { ok: true, value: result.data }
  }
}
