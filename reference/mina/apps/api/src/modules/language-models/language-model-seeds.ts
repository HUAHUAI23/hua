/**
 * The catalogue's built-in models, written on first use and never overwritten: an administrator's
 * edits stay. Ids are the vendors' official model ids, checked against each vendor's own docs on
 * 2026-10-12 (DeepSeek, Anthropic, OpenAI, 阿里云百炼, Kimi, 火山方舟, 智谱); 蘑菇云 names the few it
 * renames. `qwen3.7-max` (the undated id) is text only; its dated 2026-06-08 snapshot reads images.
 * `video` is set only where the vendor documents video input: 火山方舟 takes `video_url` parts for the
 * Doubao Seed family (checked 2026-11-22); the rest stay unknown and analyse reference videos from stills.
 */
import type { CreateLanguageModel } from '@mina/contracts/modules/language-models'

export const languageModelSeeds: readonly (CreateLanguageModel & { id: string })[] = [
  { id: 'deepseek-flash', displayName: 'DeepSeek V4.1 Flash', vendor: 'DeepSeek', vision: true, defaultFor: ['mogu'],
    price: { currency: 'CNY', input: 1, output: 4, note: '空闲时段' }, note: '低成本推理与编程候选；空闲时段更划算',
    relayNames: { mogu: 'deepseek-v4.1-flash' } },
  { id: 'qwen3.8-flash', displayName: 'Qwen3.8 Flash', vendor: '通义千问', vision: true, pick: 'value',
    price: { currency: 'CNY', input: 0.8, output: 2.7 }, note: '国产性价比万金油；问答、代码、图文理解、长文档' },
  { id: 'gpt-6-luna', displayName: 'GPT-6 Luna', vendor: 'OpenAI', vision: true, pick: 'allround',
    price: { currency: 'USD', input: 0.1, output: 0.5 }, note: '低成本万金油；日常问答、代码辅助、大量调用' },
  { id: 'kimi-k3', displayName: 'Kimi K3', vendor: 'Moonshot', vision: true, pick: 'strongest',
    price: { currency: 'CNY', input: 20, output: 100 }, note: '高难编程、长程 Agent、复杂研究；能力优先' },
  { id: 'claude-haiku-5-5', displayName: 'Claude Haiku 5.5', vendor: 'Anthropic', vision: true,
    price: { currency: 'USD', input: 0.1, output: 0.5, note: '输入 ≤100K' }, note: 'Claude 低成本高速选择；问答、摘要、分类、信息提取' },
  { id: 'doubao-seed-2-1-turbo-260628', displayName: 'Doubao Seed 2.1 Turbo', vendor: '豆包', vision: true, video: true,
    price: { currency: 'CNY', input: 3, output: 15, note: '标准档' }, note: '豆包日常首选；通用问答、看图，成本低于 Pro' },
  { id: 'doubao-seed-2-1-pro-260628', displayName: 'Doubao Seed 2.1 Pro', vendor: '豆包', vision: true, video: true,
    price: { currency: 'CNY', input: 6, output: 30, note: '系列标准价' }, note: '豆包旗舰；复杂推理、代码、多模态任务' },
  { id: 'glm-5.3', displayName: 'GLM-5.3', vendor: '智谱', vision: false,
    price: { currency: 'CNY', input: 8, output: 28 }, note: '复杂软件工程、文本推理与 Agent' },
  { id: 'qwen3.7-max', displayName: 'Qwen3.7 Max', vendor: '通义千问', vision: false,
    price: { currency: 'CNY', input: 12, output: 36 }, note: '复杂文本推理、编程、办公；同价可优先考虑 3.8 Max' },
  { id: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', vendor: 'Anthropic', vision: true,
    price: { currency: 'USD', input: 2, output: 10, note: '基础模型价' }, note: '日常编程、修 Bug、文档工作',
    relayNames: { mogu: 'claude-sonnet-5-5-premium' } },
  { id: 'gpt-6-sol', displayName: 'GPT-6 Sol', vendor: 'OpenAI', vision: true,
    price: { currency: 'USD', input: 2, output: 10, note: '基础模型价' }, note: '复杂代码、工具调用、Agent 工作流',
    relayNames: { mogu: 'gpt-6-sol-premium' } },
  { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', vendor: 'Anthropic', vision: true,
    price: { currency: 'USD', input: 4, output: 20, note: '基础模型价' }, note: '复杂工程、长程编程、知识工作',
    relayNames: { mogu: 'claude-opus-5-5-premium' } },
  { id: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', vendor: 'OpenAI', relayNames: { mogu: null } },
  { id: 'gpt-6.1-luna', displayName: 'GPT-6.1 Luna', vendor: 'OpenAI', relayNames: { mogu: null } },
  { id: 'gpt-5.6-sol', displayName: 'GPT-5.6 Sol', vendor: 'OpenAI', relayNames: { mogu: null } },
  { id: 'gpt-5.6-luna', displayName: 'GPT-5.6 Luna', vendor: 'OpenAI', relayNames: { mogu: null } },
]
