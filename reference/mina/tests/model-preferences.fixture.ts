import type { AccountLanguageModelsResponse } from '@mina/contracts/modules/language-models'

export function modelPreferences(source: 'system' | 'user' = 'user'): AccountLanguageModelsResponse {
  const item = { assistant: null, script: null, fast: null, review: null, video: null, audio: null }
  const inherited = {
    assistant: { model: 'gemini-3.7-flash', source: 'platform' as const, available: true },
    script: { model: 'deepseek-flash', source: 'platform' as const, available: true },
    fast: { model: 'deepseek-flash', source: 'platform' as const, available: true },
    review: { model: 'claude-sonnet-5-5', source: 'platform' as const, available: true },
    // No platform default: reference videos are watched by the conversation's model.
    video: { source: 'platform' as const, available: false },
    // No speech model either: the words of a reference come from its subtitles.
    audio: { source: 'platform' as const, available: false },
  }
  const items: AccountLanguageModelsResponse['items'] = [
    { id: 'gemini-3.7-flash', displayName: 'Gemini 3.7 Flash', vision: true, pick: 'allround', connections: [{ id: 'mogu', label: '蘑菇云' }] },
    { id: 'deepseek-flash', displayName: 'DeepSeek V4.1 Flash', vision: false, pick: 'value', connections: [{ id: 'mogu', label: '蘑菇云' }] },
    { id: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', vision: true, pick: 'strongest', connections: [{ id: 'mogu', label: '蘑菇云' }, { id: 'official', label: '官方连接' }] },
    { id: 'kimi-k3', displayName: 'Kimi K3', vision: true, connections: [{ id: 'official', label: '官方连接' }] },
  ]
  return { source, items: source === 'user' ? items : items.map((item, index) => ({ ...item, connections: [], ...(index < 3 ? { price: { input: index + 1, output: index === 2 ? 15 : index + 1 } } : {}) })), item, inherited, effective: structuredClone(inherited) }
}
