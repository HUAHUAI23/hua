/**
 * Replies agents actually wrote on the canary, kept as the parser's regression set
 * (docs/design/agent-plaza/20 §5). Each case keeps the reply's structure exactly — markers,
 * spacing, line breaks, stray characters — with the prose and argument text shortened. The source
 * is the `agent_llm_calls` row it was taken from. A new failure seen in production is added here
 * before it is fixed, so the fix is proven against the real shape and stays fixed.
 */
export interface ReplayCase {
  source: string
  model: string
  /** What the model was asked for: a whole step, or only the block a step left out. */
  mode: 'step' | 'actions_only'
  raw: string
  expected: {
    /** The text the person reads, exactly. */
    text: string
    /** The calls read, by tool name, in order. */
    tools: string[]
    repaired?: boolean
    problem?: boolean
  }
}

export const REPLAY_CASES: readonly ReplayCase[] = [
  {
    source: 'agent_llm_call_b8741808-ea77-4adb-b624-7d6b931e7a2b',
    model: 'gpt-6.1-sol',
    mode: 'step',
    // The Markdown name as a heading over a real block, after a space.
    raw: ' 明白，访谈是画面主体。我先检查镜头的资产引用，再修订。 **actions** \n<actions>\n[{"tool":"read_document","args":{"kind":"storyboard","offset":0,"limit":6000}},{"tool":"read_workspace","args":{"section":"assets"}}]\n</actions>',
    expected: { text: '明白，访谈是画面主体。我先检查镜头的资产引用，再修订。', tools: ['read_document', 'read_workspace'] },
  },
  {
    source: 'agent_llm_call_353d84d3-99f4-4c3b-a8a8-53ddc7c63029',
    model: 'gpt-6.1-sol',
    mode: 'step',
    // The heading, a blank line, then the block.
    raw: ' 这次生成结束，但镜头都没有产出视频。我先检查镜头当前状态。 **actions**\n\n<actions>\n[{"tool":"read_workspace","args":{"section":"shots"}}]\n</actions>',
    expected: { text: '这次生成结束，但镜头都没有产出视频。我先检查镜头当前状态。', tools: ['read_workspace'] },
  },
  {
    source: 'agent_llm_call_2be4cd6d-6e2a-40a4-85fc-d9c5aca6a665',
    model: 'gpt-6.1-sol',
    mode: 'step',
    raw: ' 我会按原样重试这 6 个镜头。若再次失败，我会如实说明并停止。 **actions**\n\n<actions>\n[{"tool":"generate_shot_videos","args":{"shots":"all","basis":"上一轮 0/6 产出，按原样重试一次。"}}]\n</actions>',
    expected: { text: '我会按原样重试这 6 个镜头。若再次失败，我会如实说明并停止。', tools: ['generate_shot_videos'] },
  },
  {
    source: 'agent_llm_call_aa509a33-35a9-44d1-bebb-782edad1bb0e',
    model: 'gpt-6.1-sol',
    mode: 'step',
    // The heading and nothing after it: the reply announced work and ran nothing.
    raw: '6 个镜头都已生成成功，总时长 90 秒。现在按分镜顺序拼接成片。 **actions**',
    expected: { text: '6 个镜头都已生成成功，总时长 90 秒。现在按分镜顺序拼接成片。', tools: [] },
  },
  {
    source: 'agent_llm_call_84003909-97ad-460a-ac32-5bbd41ace7f7',
    model: 'gpt-6.1-sol',
    mode: 'step',
    // The heading glued to the last sentence.
    raw: ' 现在先把统一画面风格写入制作；风格完成后再补齐主持人资产。**actions**',
    expected: { text: '现在先把统一画面风格写入制作；风格完成后再补齐主持人资产。', tools: [] },
  },
  {
    source: 'agent_llm_call_b3082698-d472-4ef1-8df5-24cbb54604bc',
    model: 'gpt-6.1-sol',
    mode: 'step',
    // Line-continuation backslashes around the array (canary problem: "Unrecognized token '\'").
    raw: '我按 90 秒重写分镜。\n\n<actions>\\\n[{"tool":"write_storyboard","args":{"basis":"用户要求前段聚焦对谈。","instruction":"重写全部镜头，总时长 90 秒。","shots":["sh_7k2m","sh_4p9c"]}}]\\\n</actions>',
    expected: { text: '我按 90 秒重写分镜。', tools: ['write_storyboard'], repaired: true },
  },
  {
    source: 'agent_llm_call_a25e0fc6-dfaf-49a5-84cb-7b24e00c8611',
    model: 'deepseek-flash',
    mode: 'step',
    // Several independent calls in one block, one with a nested plan.
    raw: '先读剧本附件并定下目标时长。\n\n<actions>\n[{"tool":"read_material","args":{"handle":"chat_message_x:1","offset":0,"limit":12000}},{"tool":"load_guide","args":{"key":"narrative_short"}},{"tool":"set_target_length","args":{"seconds":180,"basis":"附件标注“时长：3分钟”"}},{"tool":"update_plan","args":{"items":[{"id":"script","title":"录入并定稿文案","status":"active"},{"id":"final","title":"拼接成片","status":"pending"}]}}]\n</actions>',
    expected: { text: '先读剧本附件并定下目标时长。', tools: ['read_material', 'load_guide', 'set_target_length', 'update_plan'] },
  },
  {
    source: 'completion: canary shape after agent_llm_call_aa509a33',
    model: 'gpt-6.1-sol',
    mode: 'actions_only',
    // Asked for the block alone, the same model answers with its heading and a bare array.
    raw: '**actions**\n[{"tool":"compose_final_cut","args":{}}]',
    expected: { text: '', tools: ['compose_final_cut'], repaired: true },
  },
  {
    source: 'completion: bare array',
    model: 'gpt-6.1-sol',
    mode: 'actions_only',
    raw: '```json\n[{"tool":"compose_final_cut","args":{}}]\n```',
    expected: { text: '', tools: ['compose_final_cut'] },
  },
  {
    source: 'completion: declined',
    model: 'gpt-6.1-sol',
    mode: 'actions_only',
    raw: '<actions>[]</actions>',
    expected: { text: '', tools: [] },
  },
]
