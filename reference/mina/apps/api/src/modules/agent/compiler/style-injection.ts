import type { CompileReport } from '@mina/contracts/modules/agent/plan-graph'
import type { StylePromptProfile } from '@mina/contracts/modules/agent/style-profile'
import { addAdjustment } from './compile-report'

/** Apply the selected style without interpreting or rewriting creative prose. */
export const appendStylePrompt = (prompt: string, style: StylePromptProfile): string =>
  [prompt, `Style: ${style.prompt}`,
    ...(style.negativePrompt ? [`Avoid: ${style.negativePrompt}`] : [])].join('\n\n')

export const applyStyleToPrompt = (prompt: string, style: StylePromptProfile | undefined, report: CompileReport,
  medium: 'image' | 'video'): string => {
  if (!style) return prompt
  addAdjustment(report, 'style_applied', { medium })
  return appendStylePrompt(prompt, style)
}
