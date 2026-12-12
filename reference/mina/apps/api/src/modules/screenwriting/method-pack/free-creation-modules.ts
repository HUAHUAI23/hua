// 原方法是创作参考，当前步骤声明交付；不再注入旧工作台的字段与标记协议。
// 方法参考的使用规则（只读平台提供的材料、示例不是本作品事实等）由平台系统协议统一说明一次，
// 不在每个模块里重复。
import type { ScriptPlaybookModule } from '@mina/contracts/modules/screenwriting'
import type { MinaLocale } from '@mina/i18n'
import { authoredZhStepReferences } from './authored-zh.generated'
import { moduleMetadata } from './module-metadata'

export const freeCreationModules = (locale: MinaLocale): ScriptPlaybookModule[] => structuredClone(moduleMetadata[locale]).map(module => ({
  ...module, name: module.name.replace(/强制|硬性|红线/g, '').replace(/校验器|验证器|拦截器/g, '审阅参考'), activateWhen: [...module.activateWhen], version: 6,
  body: [
    '<method_reference>',
    locale === 'zh-Hans' ? authoredZhStepReferences[module.key as keyof typeof authoredZhStepReferences] : module.body,
    '</method_reference>',
  ].join('\n'),
}))

export const isBuiltinScriptModuleKey = (key: string) => moduleMetadata['zh-Hans'].some(module => module.key === key)
