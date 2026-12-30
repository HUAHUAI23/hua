/** 首轮输出独立评分，语义不合格时仍统计可解析资产中的重复项。 */
import { AssetExtractionOutputSchema, jsonOutputParser, parseStoryboardOutput, reconcileAssetsExtraction } from '@hua/chains'
import type { Sample } from './samples.ts'

const parseAssets = jsonOutputParser(AssetExtractionOutputSchema)

function matches(text: string, alternatives: string) {
  return alternatives.split('|').some(word => text.includes(word))
}

function normalize(name: string) {
  return name.normalize('NFKC').trim().toLowerCase()
}

/**
 * @param sample - 类别、名称别称和造型标注。
 * @param raw - 模型首轮回复。
 * @returns 协议诊断、未命中项及同类同名或别名拆分的重复数。
 */
export function scoreAssets(sample: Sample, raw: string) {
  const parsed = parseAssets(raw)
  if (!parsed.ok) return { protocol: false, issues: parsed.issues.map(item => item.code), metrics: null }
  const result = reconcileAssetsExtraction(parsed.value, [])
  const seen = new Set<string>()
  const missing = []
  const looks = sample.looks
  const states: string[] = []
  let duplicates = 0
  for (const asset of parsed.value.assets) {
    const labels = sample.assets[asset.assetType]
    const names = [asset.name, ...asset.aliases].map(normalize)
    const label = labels.find(item => item.split('|').some(name => names.includes(normalize(name))))
    const id = asset.assetType + '/' + (label ?? normalize(asset.name))
    if (seen.has(id)) duplicates++
    seen.add(id)
    if (asset.assetType === 'character' && looks && label === looks.character) {
      for (const state of asset.states) states.push(state.title + ' ' + (state.description ?? ''))
    }
  }
  for (const [kind, labels] of Object.entries(sample.assets)) {
    for (const label of labels) if (!seen.has(kind + '/' + label)) missing.push(kind + '/' + label)
  }
  const missingLooks = looks?.markers.filter(marker => !states.some(state => matches(state, marker))) ?? []
  return {
    protocol: result.ok, issues: result.ok ? [] : result.issues.map(item => item.code),
    metrics: { missing, duplicates, missingLooks },
  }
}

/**
 * @param sample - 按剧情标注的关键词组。
 * @param raw - 模型首轮回复。
 * @returns 分镜协议诊断及正文覆盖，标题和来源不计入覆盖。
 */
export function scoreStoryboard(sample: Sample, raw: string) {
  const result = parseStoryboardOutput(raw, { knownRefs: new Set() })
  if (!result.ok) return { protocol: false, issues: result.issues.map(item => item.code), metrics: null }
  const body = result.value.parsedShots.map(shot => shot.body).join('\n')
  const missed = sample.beats.filter(beat => !matches(body, beat))
  return {
    protocol: true, issues: [],
    metrics: { shots: result.value.shots.length, covered: sample.beats.length - missed.length, total: sample.beats.length, missed },
  }
}
