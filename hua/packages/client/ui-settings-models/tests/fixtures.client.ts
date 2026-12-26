import type { ConnectionVendorView } from '@hua/connections/types'

export const seedream = 'image/volcengine/doubao-seedream-5-5-261028'
export const seedreamPro = 'image/volcengine/doubao-seedream-5-0-pro-260628'

/** The fields of the Host's vendor list that the dialog reads, with a small model set. */
export const vendors: readonly ConnectionVendorView[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    keyUrl: 'https://platform.openai.com/api-keys',
    offers: [
      {
        kind: 'llm', format: 'openai-responses', relayFormat: 'openai-compatible', families: 'GPT',
        baseUrl: 'https://api.openai.com/v1', models: [{ id: 'gpt-4o', name: 'GPT-4o' }, { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini' }],
      },
      {
        kind: 'image', format: 'openai-images', relayFormat: 'openai-images', families: 'GPT Image',
        baseUrl: 'https://api.openai.com/v1', models: [{ id: 'image/openai/gpt-image-1', name: 'GPT Image 1' }],
      },
    ],
  },
  {
    id: 'volcengine',
    name: 'Volcengine · 火山方舟',
    keyUrl: 'https://console.volcengine.com/ark/apiKey',
    offers: [{
      kind: 'image', format: 'volcengine-ark', relayFormat: 'volcengine-ark', families: 'Seedream',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      models: [{ id: seedreamPro, name: 'Seedream 5.0 Pro' }, { id: seedream, name: 'Seedream 5.5' }],
    }, {
      kind: 'video', format: 'volcengine-ark', relayFormat: 'volcengine-ark', families: 'Seedance',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      models: [{ id: 'video/volcengine/seedance-1-pro', name: 'Seedance 1 Pro' }],
    }],
  },
  {
    id: 'compatible',
    name: 'OpenAI compatible',
    offers: [{ kind: 'llm', format: 'openai-compatible', relayFormat: 'openai-compatible', families: 'Qwen', models: [] }],
  },
]
