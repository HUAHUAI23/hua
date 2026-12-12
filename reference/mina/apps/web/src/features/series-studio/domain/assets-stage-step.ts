/**
 * 资产阶段的三步时序：先从剧本抽出本集要用的资产，再把它们跑出参考图，
 * 参考图齐了才轮到分镜表——分镜表会引用这些资产，引用一个还没有参考图
 * 的角色，后面每一镜都得返工。
 *
 * 程序上不拦这个顺序，但界面必须说清楚现在该做哪一步：任何时候只有一个
 * 被推荐的动作。
 */
export type AssetsStageStep = 'extract' | 'images' | 'storyboard'

export interface AssetsStageFacts {
  /** 本集挂上的资产数。 */
  assetCount: number
  /** 其中当前状态已经有参考图的资产数。 */
  withImageCount: number
}

export const assetsStageStep = (facts: AssetsStageFacts): AssetsStageStep => {
  if (facts.assetCount === 0) {
    return 'extract'
  }
  return facts.withImageCount < facts.assetCount ? 'images' : 'storyboard'
}
