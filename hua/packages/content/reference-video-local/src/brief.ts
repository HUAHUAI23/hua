/** 拆解事实与本片的复刻选择分别保存，旧候选没有概述时仍可逐镜阅读。 */
import { REFERENCE_FOCUS } from '@hua/reference-video'
import { z } from 'zod'

const paragraph = z.string().max(4000)
export const observations = z.strictObject({
  style: paragraph, structure: paragraph, narrative: paragraph, cast: paragraph,
})

export const brief = observations.extend({
  focus: z.array(z.enum(REFERENCE_FOCUS)).max(REFERENCE_FOCUS.length),
  replacements: paragraph,
})
export const briefPatch = brief.partial()

export function summarize(parts: readonly z.output<typeof observations>[]) {
  function combine(key: keyof z.output<typeof observations>) {
    return [...new Set(parts.map(part => part[key].trim()).filter(Boolean))].join('\n').slice(0, 4000)
  }
  return { style: combine('style'), structure: combine('structure'), narrative: combine('narrative'), cast: combine('cast') }
}
