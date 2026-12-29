/** 集数建议沿用 mina revision-presentation 的总数表达，兼容中文数字和按集标注的原文。 */
import { MAX_EPISODES } from './types.ts'

const CHINESE_DIGITS = '零一二三四五六七八九'

/** 只解析 1–999 的阿拉伯数字和中文数字，其余返回 0。 */
function parseEpisodeNumber(raw: string): number {
  if (/^\d{1,3}$/.test(raw)) return Number(raw)
  const match = /^(?:([一二两三四五六七八九])?(百)零?)?(?:([一二两三四五六七八九])?(十))?([一二两三四五六七八九])?$/.exec(raw)
  if (!match) return 0
  const digit = (value: string | undefined) => value === undefined ? 0 : value === '两' ? 2 : CHINESE_DIGITS.indexOf(value)
  const [, hundreds, hundred, tens, ten, ones] = match
  return (hundred ? (digit(hundreds) || 1) * 100 : 0) + (ten ? (digit(tens) || 1) * 10 : 0) + digit(ones)
}

const totals = [
  /(?:总集数|集数)\s*[:：]\s*([0-9零一二两三四五六七八九十百]+)/u,
  /(?:共|全剧共?|总共|一共|合计|全长|总集数|集数|共计|全)\s*[:：]?\s*([0-9零一二两三四五六七八九十百]+)\s*集/u,
  /([0-9零一二两三四五六七八九十百]+)\s*集(?:的)?(?:短剧|剧集|连续剧|网剧|竖屏剧)/u,
  /\b(\d+)[- ]episode (?:series|season|drama|show)\b/i,
  /\b(?:total of|in total|altogether)\s+(\d+)\s+episodes\b/i,
  /\b(\d+)\s+episodes\b/i,
]

/**
 * @param text - 已采用的大纲或当前原文。
 * @param numbered - 原文允许以最大集号推断总数，大纲中的单集引用不算总数。
 * @returns 明示或推断的总数，没有标注时由调用方继续查找。
 */
export function detectEpisodeCount(text: string, numbered: boolean): number | undefined {
  for (const pattern of totals) {
    const count = parseEpisodeNumber(pattern.exec(text)?.[1] ?? '')
    if (count) return Math.min(count, MAX_EPISODES)
  }
  if (!numbered) return undefined
  let max = 0
  for (const match of text.matchAll(/第\s*([0-9零一二两三四五六七八九十百]+)\s*集|\bepisode\s+(\d+)\b/gi)) {
    max = Math.max(max, parseEpisodeNumber(match[1] ?? match[2] ?? ''))
  }
  return max ? Math.min(max, MAX_EPISODES) : undefined
}
