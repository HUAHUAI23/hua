/** 确定性的单链 JSON 输出解析与可选字段空值还原。模型容错留给有限修复循环。 */
import type { ShotId } from '@hua/contracts'
import { z } from 'zod'
import type { ChainDiagnostic, ChainErrorCode } from './errors.ts'

/** 输出校验产生的单条问题，保留定位路径与可选镜号。 */
export interface ChainOutputIssue {
  readonly code: string
  readonly message: string
  readonly path?: string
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

function unionBranches(schema: JsonSchemaObject): readonly JsonSchemaObject[] | undefined {
  const raw = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : undefined
  if (!raw?.length) return undefined
  const branches = raw.filter(isRecord)
  return branches.length ? branches : undefined
}

function acceptsNull(schema: unknown): boolean {
  if (!isRecord(schema)) return false
  if (schema.type === 'null' || schema.nullable === true) return true
  if (Array.isArray(schema.type) && schema.type.includes('null')) return true
  return unionBranches(schema)?.some(acceptsNull) ?? false
}

function isObjectBranch(branch: JsonSchemaObject): boolean {
  return isRecord(branch.properties) || branch.type === 'object'
}

function requiredKeys(schema: JsonSchemaObject): readonly string[] {
  return Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === 'string') : []
}

function branchFor(value: unknown, branches: readonly JsonSchemaObject[]): JsonSchemaObject | undefined {
  if (Array.isArray(value)) {
    const arrays = branches.filter(branch => branch.type === 'array')
    return arrays.length === 1 ? arrays[0] : undefined
  }
  if (!isRecord(value)) return undefined
  const objects = branches.filter(isObjectBranch)
  if (objects.length === 1) return objects[0]
  // 分支存在 const 判别字段且全部命中时直接确定目标分支。
  const discriminated = objects.filter(branch => {
    const properties = isRecord(branch.properties) ? branch.properties : {}
    const consts = Object.entries(properties).filter(([, property]) => isRecord(property) && 'const' in property)
    return consts.length > 0 && consts.every(([key, property]) => isRecord(property) && value[key] === property.const)
  })
  if (discriminated.length === 1) return discriminated[0]
  const candidates = discriminated.length ? discriminated : objects
  const fitting = candidates.filter(branch => {
    const properties = isRecord(branch.properties) ? branch.properties : {}
    const keys = Object.keys(value).filter(key => value[key] !== null)
    return (branch.additionalProperties !== false || keys.every(key => key in properties))
      && requiredKeys(branch).every(key => value[key] !== undefined && value[key] !== null)
  })
  return fitting.length === 1 ? fitting[0] : undefined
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

/**
 * 严格 JSON Schema 下模型常将省略的可选字段写成 `null`；此函数将非空可选字段上的 `null` 还原为缺省。
 * 必填字段与允许 `null` 的字段原样保留；无法唯一归属的联合分支不改动，交由后续校验报错。
 * @param value - JSON.parse 得到的原始值。
 * @param shape - 对应的 JSON Schema 对象。
 * @returns 仅移除可安全还原的 `null` 可选键后的值。
 */
export function restoreOptionalJsonFields(value: unknown, shape: unknown): unknown {
  if (!isRecord(shape) || value === null || typeof value !== 'object') return value
  const branches = unionBranches(shape)
  if (branches) {
    const branch = branchFor(value, branches)
    return branch ? restoreOptionalJsonFields(value, branch) : value
  }
  if (Array.isArray(value)) {
    return isRecord(shape.items) ? value.map(item => restoreOptionalJsonFields(item, shape.items)) : value
  }
  if (!isRecord(value)) return value
  const properties = isRecord(shape.properties) ? shape.properties : undefined
  const additional = isRecord(shape.additionalProperties) ? shape.additionalProperties : undefined
  if (!properties && !additional) return value
  const propertyMap = properties ?? {}
  const required = requiredKeys(shape)
  const closed = shape.additionalProperties === false
  return Object.fromEntries(Object.entries(value)
    .filter(([key, item]) => item !== null || (key in propertyMap
      ? acceptsNull(propertyMap[key]) || required.includes(key)
      : !closed && !(additional && !acceptsNull(additional))))
    .map(([key, item]) => [key, restoreOptionalJsonFields(item, key in propertyMap ? propertyMap[key] : additional)]))
}

/**
 * 解析单段 JSON 文本。截断、尾逗号、夹杂说明文字或多个代码块均判为格式错误。
 * @param raw - 模型返回的原始文本。
 * @returns 解析出的 JSON 值或格式错误诊断。
 */
export function parseJsonValue(raw: string): ChainOutputParseResult<unknown> {
  try {
    return { ok: true, value: JSON.parse(unwrapJsonFence(raw)) }
  } catch (error) {
    const message = error instanceof Error && error.message.trim() ? error.message.trim() : 'Invalid JSON.'
    return { ok: false, kind: 'format', issues: [{ code: 'JSON_SYNTAX', path: '$', message }] }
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
 * 将输出校验条目归一化为可持久化的 `ChainDiagnostic`，附带定位路径并截断超长消息。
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
      const mapped: ChainOutputIssue[] = result.error.issues.map(issue => ({
        code: 'SCHEMA_INVALID',
        path: issue.path.join('.') || '$',
        message: issue.message,
      }))
      const [first, ...rest] = mapped
      return {
        ok: false,
        kind: 'format',
        issues: first ? [first, ...rest] : [{ code: 'SCHEMA_INVALID', path: '$', message: 'Invalid output schema.' }],
      }
    }
    if (validate) return validate(result.data)
    return { ok: true, value: result.data }
  }
}
