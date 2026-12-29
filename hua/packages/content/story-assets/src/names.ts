/** Scope-local asset names for prompt editing. Stored prompts retain the original keys. */
import type { AssetVariant, AssetView } from './contract.ts'

type NamedAsset = Pick<AssetView, 'type' | 'name' | 'refKey' | 'variantRefs'> & {
  readonly variants?: readonly Pick<AssetVariant, 'refKey' | 'title'>[]
}

/**
 * @param variants - Live looks in creation order.
 * @returns Prompt labels without media or inheritance data.
 */
export function variantRefs(variants: readonly AssetVariant[]) {
  return variants.map(({ refKey, title }) => ({ refKey, title }))
}
const kinds = { character: '角色', scene: '场景', prop: '道具' }
const reserved = /^(?:char|scene|prop|var|img|voice|upload)_|^(?:prev|keyframe)$/
const identity = (name: string) => name.normalize('NFKC').trim().toLowerCase()

/**
 * Build a reversible prompt vocabulary. A name shared by several types needs a qualifier.
 * @param assets Live assets in the same canvas or project.
 * @returns Bare labels by key, exact lookup and prompt conversion functions.
 */
export function assetNames(assets: readonly NamedAsset[]) {
  const groups = Map.groupBy(assets, asset => identity(asset.name))
  const labels = new Map<string, string>()
  const keys = new Map<string, string>()
  const ambiguous = new Map<string, string[]>()
  for (const [name, group] of groups) {
    const choices: string[] = []
    for (const asset of group) {
      const base = reserved.test(asset.name) || /^[@「]/.test(asset.name) ? `「${asset.name}」` : asset.name
      const label = group.length > 1 ? `${base}（${kinds[asset.type]}）` : base
      labels.set(asset.refKey, label)
      keys.set(label, asset.refKey)
      choices.push(label)
    }
    if (group.length > 1) ambiguous.set(name, choices)
  }

  // A suffix in ordinary prose must not extend a stored reference into a longer name.
  const bare = [...keys.keys(), ...assets.filter(a => ambiguous.has(identity(a.name))).map(a => a.name)].sort()
  for (const [index, label] of bare.entries()) {
    const key = keys.get(label)
    if (key && bare[index + 1]?.startsWith(label)) {
      const quoted = `「${label}」`
      labels.set(key, quoted)
      keys.set(quoted, key)
    }
  }
  // Keep asset labels intact when adding compound names. Disambiguate duplicate
  // titles and literal asset names such as “林岚 · 雨衣” in creation order.
  for (const asset of assets) {
    for (const variant of asset.variants ?? asset.variantRefs ?? []) {
      const base = `${labels.get(asset.refKey)} · ${variant.title}`
      let label = base
      for (let suffix = 2; keys.has(label) || ambiguous.has(identity(label)); suffix++) {
        label = `${base}（${suffix}）`
      }
      labels.set(variant.refKey, label)
      keys.set(label, variant.refKey)
    }
  }
  const tokens = [...new Set([...keys.keys(), ...bare])]
    .sort((a, b) => b.length - a.length)

  function display(text: string) {
    return text.replace(/(?<!@)@((?:char|scene|prop|var)_[\w-]+)/g, (token, key: string) => {
      const label = labels.get(key)
      return label ? '@' + label : token
    })
  }

  function encode(text: string) {
    const choices = new Set<string>()
    let result = ''
    let start = 0
    for (const { index } of text.matchAll(/(?<!@)@/g)) {
      if (index < start) continue
      const label = tokens.find(value => text.startsWith(value, index + 1)
        && !/[\w-]/.test(text[index + 1 + value.length] ?? ''))
      if (!label) continue
      const key = keys.get(label)
      if (!key) {
        for (const choice of ambiguous.get(identity(label)) ?? []) choices.add('@' + choice)
        continue
      }
      result += text.slice(start, index) + '@' + key
      start = index + 1 + label.length
    }
    return { text: result + text.slice(start), choices: [...choices] }
  }

  return { labels, display, encode, key: (label: string) => keys.get(label) }
}

/**
 * Preserve machine references, including deleted keys, before resolving a display name.
 * @param ref Bare or @-prefixed reference.
 * @param list Scope reader used only for names.
 * @returns Stable key or the original unknown name.
 */
export function assetKey(ref: string, list: () => readonly NamedAsset[]) {
  const bare = ref.replace(/^@/, '')
  return reserved.test(bare) ? bare : assetNames(list()).key(bare) ?? bare
}
