/** 估价因缺价失败时，在通用工具行下方指明模型并提供价格设置入口。 */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './cards.module.css'

const CODES = new Set(['HUA_CHAIN_ESTIMATE_UNAVAILABLE', 'HUA_PLY_APPROVAL_REQUIRED'])

/**
 * 链与工作台工具的缺价文案以“缺少模型价格”开头并以“（模型：…）”结尾。
 * @param block - 失败的工具结果。
 * @returns 缺价模型的 `provider/model`，其他失败返回 undefined。
 */
export function unpricedModel(block: {
  readonly error?: { readonly code: string }
  readonly content: readonly { readonly type: string; readonly text?: string }[]
}): string | undefined {
  if (!block.error || !CODES.has(block.error.code)) return
  const text = block.content.map(part => part.type === 'text' ? part.text ?? '' : '').join('\n')
  return /缺少模型价格[\s\S]*?（模型：([^（）\n]+)）/.exec(text)?.[1]
}

/** @param props - 缺价模型与打开其价格设置的操作。
 * @returns 指明模型的提示与入口。
 */
export function PriceMissingNotice({ model, open, t }: {
  readonly model: string
  readonly open: (modelKey: string) => void
  readonly t: PropsLocale<'huaCards'>['t']
}) {
  return <section className={css.card} data-card-kind="price-missing">
    <p role="status">{t('priceMissing', { model: model.slice(model.indexOf('/') + 1) })}</p>
    <footer>
      <button type="button" onClick={() => { open(model) }}>{t('priceSettings')}</button>
    </footer>
  </section>
}
