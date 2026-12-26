/** 分镜和制作链只按本次请求冻结的清单解析名称。 */
import { assetNames } from '@hua/story-assets/types'
import type { RemoteAssetManifest } from '@hua/story-assets'
import { inventoryFromManifest } from './chains/assets-extract/delta.ts'
import type { ChainOutputParser } from './json-output.ts'
import { ChainError } from './errors.ts'

/**
 * @param manifest 请求保存的素材清单。
 * @returns 供模型回复和手工修改共用的名称解析器。
 */
export function promptNames(manifest: RemoteAssetManifest | undefined) {
  const names = assetNames(inventoryFromManifest(manifest))

  function parse<T>(raw: string, parser: ChainOutputParser<T>) {
    const { text, choices } = names.encode(raw)
    if (!choices.length) return parser(text)
    return {
      ok: false, kind: 'semantic',
      issues: [{
        code: 'AMBIGUOUS_ASSET', message: '同名素材需要注明类型。',
        repairMessage: `Use the qualified asset names: ${choices.join(', ')}`,
      }],
    } as const
  }

  function encode(raw: string) {
    const { text, choices } = names.encode(raw)
    if (choices.length) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    return text
  }
  return { parse, encode }
}
