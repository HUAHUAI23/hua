/** Adapter for the bundled, immutable reference library only. User method
 * bodies and author documents never pass through this adapter. Old machine
 * schemas, error verdicts and control instructions are not creative guidance. */
export function adaptBuiltinReference(source: string): string {
  const lines = source.split('\n'), kept: string[] = []
  let omitChapter = false, omitRedlines = false
  // Numeric lists inside a Chinese chapter are subsections, not boundaries.
  // Otherwise a skipped input/output template would reappear at its first list.
  const parts = /^(?:#{1,4}\s*)?第[一二三四五六七八九十]+部分[：:]?\s*.+/
  const chinese = /^(?:#{1,4}\s*)?[一二三四五六七八九十]+[、.：:]\s*.+/
  const numeric = /^(?:#{1,4}\s*)?\d+[.：:](?!\d)\s*\S.*$/
  const firstHeading = lines.find(line => parts.test(line) || chinese.test(line) || numeric.test(line)) ?? ''
  const chapter = parts.test(firstHeading) ? parts : chinese.test(firstHeading) ? chinese : numeric
  for (const line of lines) {
    if (chapter.test(line)) {
      omitChapter = /输入协议|输出协议|输出规范|标准输出|校验与|验证与|报错拦截|执行演示|实战演示|运行演示/.test(line)
      omitRedlines = false
    }
    if (/^(?:#{1,4}\s*)?红线约束[:：]/.test(line)) { omitRedlines = true; continue }
    if (omitChapter || omitRedlines) continue
    if (/分批交付约束|每次输出\s*5\s*集|后续集数按上述完整结构重复输出/.test(line)) continue
    if (/ERROR_|RED_ALERT|WARNING_|PASS（|FAIL（|未通过判语|错误代码|按照标准输出协议/.test(line)) continue
    kept.push(line)
  }
  return kept.join('\n').trim()
}

/** Compatibility for the app's old reference wrapper in frozen playbooks.
 * Update the execution interpretation without rewriting stored author methods.
 * Arbitrary custom prompts and manuscript text never pass through this path. */
export function normalizeStepMethodReference(key: string, body: string): string {
  if (!['M29', 'M41'].includes(key) || !body.startsWith('当前步骤执行约定')) return body
  return body.replace(/<original_method_reference>([\s\S]*?)<\/original_method_reference>/, (wrapped, original: string) => {
    if (!/M29_标准分集细纲模板封装器|M41\s*定稿剧本格式化输出器/.test(original)) return wrapped
    return `<method_reference>\n${key === 'M41' ? freeScreenplayPresentation : adaptBuiltinReference(original)}\n</method_reference>`
  })
}

export const freeScreenplayPresentation = `剧本表达与交付审阅

先遵循作者指定的格式、文风和阅读场景；未指定时，可建议清楚区分场景、行动、对白的常见剧本格式。△、破折号、人物全名、镜头编号或 Markdown 都是表达选择，不构成完成条件。作者也可以使用连续散文、混合格式或自己的符号体系。

通读选作参考的本集稿件与方案，观察事件顺序、因果、人物选择和集尾承接是否清楚。若已选择同集细纲，以该确认版本为依据；没有选择的材料不可假称已读取。参考资料保持原样，扩写、改写和新的选择只写入当前步骤的独立文本。若多个参考存在冲突，遵循作者本轮要求并明确处理，不把参考之一静默覆盖成另一份。

在作者选定的形式内整理表达：场景转换是否易读，人物称谓与代词是否容易理解，动作与对白是否传达所需情绪。只有歧义实际妨碍理解时才建议具体改法，不把固定排版或删代词当作统一质量标准。作者有意保留的模糊、留白、非线性与内心描写应得到尊重。

作为阶段成果步骤的方法，整合所选参考中的有用内容与作者修改，交付可直接阅读的完整正文。未被选中的步骤产物不参与整合。重新修改时，只更新当前成果文本，不重写其他步骤或前集正文。不要在正文里追加机器验收判语、工作流状态、下一步确认指令；这些由应用界面呈现。`
