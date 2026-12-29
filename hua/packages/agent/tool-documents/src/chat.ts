/** 自由对话工具共用界面的模板和会话绑定服务。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type {} from '@hua/free-chat'
import type { PromptPreset, PromptPresetId } from '@hua/prompt-presets'

const read = { sideEffect: 'read', kind: 'instant' } as const
const draft = { sideEffect: 'draft', kind: 'instant' } as const
const str = { type: 'string' } as const
const text = { ...str, required: true } as const
const nullableId = { required: true, oneOf: [str, { type: 'null' }], description: '传 null 清除当前选择。' } as const
const object = { type: 'object', additionalProperties: false } as const
const fields = { name: text, category: text, template: text }
const preset = { ...object, properties: {
  id: text, ...fields, builtin: { type: 'boolean', required: true },
  variables: { type: 'array', required: true, items: str },
} } as const
const render = (_: object, value: object) => huaToolText(JSON.stringify(value))
const binding = {
  schema: { ...object, properties: {
    collectionId: nullableId,
    preset: { required: true, oneOf: [{ ...object, properties: { id: text, text } }, { type: 'null' }] },
  } }, render,
} as const

function session(exec: ToolExecution) {
  if (!exec.agent) throw new ToolArgsError(['请在对话中调用。'])
  return exec.agent.session.id
}

function presetResult(value: PromptPreset) {
  return { ...value, variables: [...value.variables] }
}

function stringValues(values: Record<string, unknown>): values is Record<string, string> {
  return Object.values(values).every(value => typeof value === 'string')
}

/** @param ctx - 当前助手和已加载的自由对话服务。 */
export function registerChatTools(ctx: Context): void {
  ctx.huaTools.register(defineHuaTool({
    name: 'read_chat_binding', description: '读取本会话已套用的模板文本。', parameters: {}, hua: read,
    output: binding,
    execute(_, exec) { return Promise.resolve(ctx.freeChat.getBinding(session(exec))) },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'select_preset', description: '套用或清除本会话的对话模板，返回当前绑定。values 按变量名提供文本。',
    parameters: { id: nullableId, values: { type: 'object', additionalProperties: true } }, hua: draft,
    output: binding,
    execute({ id, values = {} }, exec) {
      if (!stringValues(values)) throw new ToolArgsError(['请按变量名填写文本。'])
      return Promise.resolve(ctx.freeChat.setPreset(session(exec), id === null ? null : { id: brandString<PromptPresetId>(id), values }))
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'list_presets', description: '列出对话模板的 ID、模板和变量，可按分类筛选。', parameters: { category: str }, hua: read,
    output: { schema: { type: 'array', items: preset }, render },
    execute({ category }) { return Promise.resolve(ctx.promptPresets.list(category).map(presetResult)) },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'create_preset', description: '创建对话模板，返回 ID 和模板信息。模板可使用 {{变量名}}。', parameters: fields, hua: draft,
    output: { schema: preset, render },
    execute(input) { return Promise.resolve(presetResult(ctx.promptPresets.create(input))) },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'update_preset', description: '按 ID 修改模板（修改内置模板保存为我的版本）并返回更新内容，已套用的会话保留原文本。',
    parameters: { id: text, name: str, category: str, template: str }, hua: draft,
    output: { schema: preset, render },
    execute({ id, ...patch }) { return Promise.resolve(presetResult(ctx.promptPresets.update(brandString<PromptPresetId>(id), patch))) },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'delete_preset', description: '删除用户模板或将内置模板恢复默认，返回 ID，已套用的会话保留原文本。', parameters: { id: text }, hua: draft,
    output: { schema: { ...object, properties: { id: text } }, render },
    execute({ id }) {
      ctx.promptPresets.delete(brandString<PromptPresetId>(id))
      return Promise.resolve({ id })
    },
  }))
}
