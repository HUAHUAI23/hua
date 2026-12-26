/** 提示词包工具。写操作先展示差异，确认后复核绑定并按已展示的版本提交。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { InferArgs, ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import {
  promptChainKeys, promptLocales, PromptPackError,
  type PromptModuleDraft, type PromptPackage, type PromptPackageView,
} from '@hua/prompt-packs'
import { rejectExtraKeys } from './errors.ts'
import { resolveBinding, sameScope } from './request.ts'

const text = { type: 'string', required: true } as const
const integer = { type: 'integer', required: true } as const
const target = { id: text, expectedRev: integer } as const
const location = {
  id: text, chain: { ...text, enum: promptChainKeys }, locale: { ...text, enum: promptLocales },
} as const
const edit = { ...location, expectedRev: integer } as const
const item = { ...edit, key: text } as const
const metadata = { name: text, description: { type: 'string' } } as const
type Result = { status: string } & Record<string, JsonValue>
type Change = { reason: string; commit: () => Result }

function saved(pack: PromptPackage): Result {
  return { status: 'saved', pack: { ...pack } }
}

function invalid(message: string): never {
  throw new HarnessError(message, 'HUA_PROMPT_PACK_INVALID_INPUT')
}

function stale(): never {
  throw new HarnessError('提示词包已变化，请重新读取后核对双方内容。', 'HUA_PROMPT_PACK_REV_CONFLICT')
}

function draft({ key, name, content, isEnabled }: PromptPackageView['modules'][number]) {
  return { key, name, content, isEnabled }
}

function describe(module: PromptModuleDraft): string {
  return `${module.name}（${module.isEnabled ? '启用' : '停用'}）\n${module.content}`
}

function indexOf(view: PromptPackageView, key: string) {
  const index = view.modules.findIndex(module => module.key === key)
  if (index < 0) invalid('找不到指定模块，请重新读取模块列表。')
  return index
}

export function registerPromptTools(ctx: Context) {
  const packs = ctx.promptPacks

  function register<const S extends ParameterSchemaSpec>(
    name: string, description: string, parameters: S,
    action: { read: (args: InferArgs<S>) => Result } | { change: (args: InferArgs<S>) => Change },
  ) {
    const entry = defineHuaTool({
      name, description, parameters,
      hua: { kind: 'instant', sideEffect: 'read' in action ? 'read' : 'draft', requires: ['canvas', 'promptPacks'] },
      output: {
        schema: { type: 'object', properties: { status: text }, additionalProperties: true },
        render: (_args, result: Result) => huaToolText(JSON.stringify(result)),
        presentationMeta: (_args, result: Result) => ({ schema: 'hua.prompt-pack.v1', version: 1, tool: name, status: result.status }),
      },
      async execute(args, exec) {
        rejectExtraKeys(args, Object.keys(parameters))
        const binding = resolveBinding(ctx, exec)
        const input = structuredClone(args)
        try {
          if ('read' in action) return action.read(input)
          const change = action.change(input)
          const approval = ctx.get('approval')
          const answer = await approval?.request({
            agent: binding.agent, toolName: name, callId: exec.callId, signal: exec.signal,
            reason: `请确认本机提示词变更。\n${change.reason}`,
          })
          exec.signal.throwIfAborted()
          const current = resolveBinding(ctx, exec)
          if (answer !== 'allowed-once' || current.canvasId !== binding.canvasId || !sameScope(current.scope, binding.scope)) {
            throw new HarnessError('未获本次确认或画布已切换，未修改提示词。', 'HUA_PROMPT_PACK_FORBIDDEN')
          }
          return change.commit()
        } catch (error) {
          if (error instanceof PromptPackError) {
            if (error.code === 'HUA_PROMPT_PACK_REV_CONFLICT') stale()
            throw new HarnessError('无法完成提示词操作，请检查包、版本、模块内容与生效状态。', error.code)
          }
          if (error instanceof HarnessError || exec.signal.aborted) throw error
          throw new HarnessError('提示词操作结果未确认，请重新读取后核对。', 'HUA_PROMPT_PACK_STORAGE_FAILED')
        }
      },
    })
    ctx.effect(() => ctx.huaTools.register(entry), name)
  }

  function lookup({ id, expectedRev }: InferArgs<typeof target>) {
    const pack = packs.catalog().packages.find(entry => entry.id === id)
    if (!pack) invalid('未找到提示词包，请核对包 ID。')
    if (pack.rev !== expectedRev) stale()
    return pack
  }

  register('prompt_pack_list', '列出本机提示词包，返回包 ID、版本、当前生效状态与切换版本。', {}, {
    read() {
      const catalog = packs.catalog()
      return { status: 'ok', activeRev: catalog.activeRev, packages: catalog.packages.map(pack => ({ ...pack })) }
    },
  })
  register('prompt_pack_read', '读取指定提示词包某条链的有序模块，含停用项、模块键与包版本。', location, {
    read({ id, chain, locale }) {
      const view = packs.readPackage(id, chain, locale)
      return { status: 'ok', pack: { ...view.pack }, modules: view.modules.map(draft) }
    },
  })
  register('prompt_pack_preview', '预览指定链实际使用的系统协议、启用模块与输出要求。', location, {
    read({ id, chain, locale }) {
      const { system, modules, output } = packs.preview(id, chain, locale)
      return { status: 'ok', id, system, modules, output }
    },
  })
  register('prompt_pack_export', '导出指定提示词包的双语模块为可导入的 JSON 字符串。', { id: text }, {
    read: ({ id }) => ({ status: 'ok', id, data: packs.exportPackage(id) }),
  })
  register('prompt_pack_create', '新建空白个人提示词包，返回未激活的新包。', metadata, {
    change: ({ name, description = '' }) => ({
      reason: `+ 空白包「${name}」\n${description}`, commit: () => saved(packs.createPackage({ name, description })),
    }),
  })
  register('prompt_pack_copy', '复制指定版本的提示词包，返回可编辑的个人副本。', { ...target, name: text }, {
    change(args) {
      const source = lookup(args)
      return {
        reason: `+ 从「${source.name}」复制 ${source.moduleCount} 个模块到「${args.name}」`,
        commit: () => saved(packs.copyPackage(source.id, args.name, source.rev)),
      }
    },
  })
  register('prompt_pack_import', '从导出的提示词包 JSON 字符串新建个人包，返回未激活的新包。', { data: text }, {
    change: ({ data }) => ({
      reason: `+ 导入新包，不改变当前选择\n${data}`, commit: () => saved(packs.importPackage(data)),
    }),
  })
  register('prompt_pack_rename', '修改个人提示词包名称和可选说明，返回新版本。', { ...target, ...metadata }, {
    change(args) {
      const pack = lookup(args)
      if (pack.builtin) invalid('请先复制内置包。')
      const info = { name: args.name, description: args.description ?? pack.description }
      return {
        reason: `− ${pack.name}：${pack.description}\n+ ${info.name}：${info.description}`,
        commit() {
          const result = packs.updatePackage(pack.id, info, pack.rev)
          return result.status === 'saved' ? saved(result.pack)
            : { status: 'conflict', current: { ...result.pack }, draft: { ...result.draft } }
        },
      }
    },
  })
  register('prompt_pack_delete', '删除未生效的个人提示词包及其模块，返回已删除的包 ID。', target, {
    change(args) {
      const pack = lookup(args)
      if (pack.builtin || pack.active) invalid('内置包和当前生效包不能删除。')
      return {
        reason: `− 删除「${pack.name}」及全部 ${pack.moduleCount} 个模块`,
        commit() {
          packs.deletePackage(pack.id, pack.rev)
          return { status: 'deleted', id: pack.id }
        },
      }
    },
  })
  register('prompt_pack_activate', '切换本机生效的提示词包，只影响之后开始的任务。返回生效包。', { ...target, activeRev: integer }, {
    change(args) {
      const pack = lookup(args)
      const { activeRev, packages } = packs.catalog()
      if (activeRev !== args.activeRev) stale()
      return {
        reason: `生效包：${packages.find(p => p.active)?.name} → ${pack.name}`,
        commit: () => saved(packs.activatePackage(pack.id, pack.rev, activeRev)),
      }
    },
  })

  function modify(args: InferArgs<typeof edit>, prepare: (view: PromptPackageView, items: PromptModuleDraft[]) => string): Change {
    const { id, chain, locale, expectedRev } = args
    const view = packs.readPackage(id, chain, locale)
    if (view.pack.builtin) invalid('请先复制内置包。')
    if (view.pack.rev !== expectedRev) stale()
    const items: PromptModuleDraft[] = view.modules.map(draft)
    const diff = prepare(view, items)
    return {
      reason: `「${view.pack.name}」 ${chain} · ${locale}\n${diff}`,
      commit() {
        const result = packs.replaceModules(id, chain, locale, items, expectedRev)
        if (result.status === 'conflict') {
          return { status: 'conflict', current: result.view.modules.map(draft), rev: result.view.pack.rev, draft: items.map(({ key, name, content, isEnabled }) => ({ ...(key ? { key } : {}), name, content, isEnabled })) }
        }
        return { ...saved(result.view.pack), modules: result.view.modules.map(({ key, name }) => ({ key, name })) }
      },
    }
  }

  register('prompt_module_add', '在个人包的指定链末尾添加提示词模块，返回新版本与有序模块键。', {
    ...edit, name: text, content: text, isEnabled: { type: 'boolean' },
  }, {
    change: args => modify(args, (_view, items) => {
      const module = { name: args.name, content: args.content, isEnabled: args.isEnabled ?? true }
      items.push(module)
      return `+ ${describe(module)}`
    }),
  })
  register('prompt_module_edit', '修改一个提示词模块的名称、正文或启用状态。未传字段保持原值，返回新版本与模块键。', {
    ...item, name: { type: 'string' }, content: { type: 'string' }, isEnabled: { type: 'boolean' },
  }, {
    change: args => modify(args, (view, items) => {
      const index = indexOf(view, args.key)
      const before = view.modules[index]
      if (!before) invalid('未找到模块。')
      const after = {
        key: args.key, name: args.name ?? before.name, content: args.content ?? before.content, isEnabled: args.isEnabled ?? before.isEnabled,
      }
      items[index] = after
      return `− ${describe(before)}\n+ ${describe(after)}`
    }),
  })
  register('prompt_module_move', '移动一个提示词模块到指定序号（从 1 开始），返回新顺序与版本。', { ...item, position: integer }, {
    change: args => modify(args, (view, items) => {
      const index = indexOf(view, args.key)
      if (args.position < 1 || args.position > items.length) invalid('目标序号超出模块列表。')
      const [module] = items.splice(index, 1)
      if (!module) invalid('未找到模块。')
      items.splice(args.position - 1, 0, module)
      return `「${module.name}」顺序：${index + 1} → ${args.position}`
    }),
  })
  register('prompt_module_delete', '删除个人包中一个提示词模块，返回剩余模块键与版本。', item, {
    change: args => modify(args, (view, items) => {
      const [removed] = items.splice(indexOf(view, args.key), 1)
      if (!removed) invalid('未找到模块。')
      return `− ${describe(removed)}`
    }),
  })
}
