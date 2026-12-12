import type {
  MarketKind,
  MarketListingStatus,
  MarketReportReason,
  MarketReportStatus,
  MarketSettlementStatus,
  MarketSort,
  MarketVersionStatus,
  MarketVisibility,
} from '@mina/contracts/modules/market'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import type { WebMessages } from '../../../lib/i18n-messages'

/** Credits read as a whole number when they are one, with cents of a credit otherwise. */
export const formatCredits = (value: number, locale: MinaLocale): string =>
  formatNumber(Math.round(value * 100) / 100, locale, { maximumFractionDigits: 2 })

export const priceLabel = (price: number, locale: MinaLocale, m: WebMessages): string =>
  price === 0 ? m.market_price_free() : m.market_price_credits({ count: formatCredits(price, locale) })

/** What the buyer pays and what the seller keeps, the same split the server applies. */
export const priceSplit = (price: number, commissionBps: number): { commission: number; seller: number } => {
  const commission = Math.round(price * commissionBps / 100) / 100
  return { commission, seller: Math.round((price - commission) * 100) / 100 }
}

export const kindLabel = (kind: MarketKind, m: WebMessages): string => kind === 'script' ? m.market_kind_script() : m.market_kind_studio()
export const localeLabel = (locale: string, m: WebMessages): string => locale === 'en' ? m.market_locale_en() : m.market_locale_zh()
export const visibilityLabel = (visibility: MarketVisibility, m: WebMessages): string => visibility === 'public' ? m.market_visibility_public() : m.market_visibility_hidden()

export const sortLabel = (sort: MarketSort, m: WebMessages): string =>
  sort === 'latest' ? m.market_sort_latest() : sort === 'rating' ? m.market_sort_rating() : m.market_sort_popular()

export const listingStatusLabel = (status: MarketListingStatus, m: WebMessages): string => ({
  draft: m.market_status_draft(),
  pending: m.market_status_pending(),
  published: m.market_status_published(),
  delisted: m.market_status_delisted(),
  suspended: m.market_status_suspended(),
  removed: m.market_status_removed(),
})[status]

export const versionStatusLabel = (status: MarketVersionStatus, m: WebMessages): string => ({
  pending: m.market_version_pending(),
  approved: m.market_version_approved(),
  rejected: m.market_version_rejected(),
  withdrawn: m.market_version_withdrawn(),
  superseded: m.market_version_superseded(),
})[status]

export const settlementLabel = (status: MarketSettlementStatus, m: WebMessages): string => ({
  free: m.market_settlement_free(),
  pending: m.market_settlement_pending(),
  settled: m.market_settlement_settled(),
  cancelled: m.market_settlement_cancelled(),
})[status]

export const reportReasonLabel = (reason: MarketReportReason, m: WebMessages): string => ({
  plagiarism: m.market_report_reason_plagiarism(),
  prohibited: m.market_report_reason_prohibited(),
  misleading: m.market_report_reason_misleading(),
  malicious: m.market_report_reason_malicious(),
  abuse: m.market_report_reason_abuse(),
  spam: m.market_report_reason_spam(),
  irrelevant: m.market_report_reason_irrelevant(),
  other: m.market_report_reason_other(),
})[reason]

export const reportStatusLabel = (status: MarketReportStatus, m: WebMessages): string => ({
  open: m.market_report_status_open(),
  dismissed: m.market_report_status_dismissed(),
  actioned: m.market_report_status_actioned(),
})[status]

/** Statuses worth a badge: the exceptions. A published listing shows nothing. */
export const listingStatusTone = (status: MarketListingStatus): 'none' | 'neutral' | 'warning' | 'destructive' =>
  status === 'published' ? 'none' : status === 'suspended' || status === 'removed' ? 'destructive' : status === 'pending' ? 'warning' : 'neutral'

/** A studio chain key as people read it. */
export const chainLabel = (chainKey: string, m: WebMessages): string => ({
  'conversation.general': m.market_chain_conversation(),
  'writing.novel': m.market_chain_novel(),
  'writing.screenplay': m.market_chain_screenplay(),
  'writing.storyboard': m.market_chain_storyboard(),
  'writing.episode_breakdown': m.market_chain_episode_breakdown(),
  'writing.episode_plan': m.market_chain_episode_plan(),
  'assets.curation': m.market_chain_assets_curation(),
  'assets.extract': m.market_chain_assets_extract(),
  'style.bind': m.market_chain_style(),
  'production.single_shot': m.market_chain_single_shot(),
  'production.storyboard_to_video': m.market_chain_storyboard_video(),
  'production.node_form_revise': m.market_chain_node_form(),
  'reference.analyze': m.market_chain_reference_analyze(),
  'production.review': m.market_chain_production_review(),
} as Record<string, string>)[chainKey] ?? chainKey

const CHAIN_FAMILIES = ['conversation', 'writing', 'assets', 'style', 'production'] as const

/** Studio chains grouped the way the prompt editor groups them: conversation, writing, assets, style, production. */
export const groupChainsByFamily = (chains: string[], m: WebMessages): Array<{ family: string; label: string; chains: string[] }> =>
  CHAIN_FAMILIES.map(family => ({
    family,
    label: ({ conversation: m.prompt_editor_family_conversation(), writing: m.prompt_editor_family_writing(), assets: m.prompt_editor_family_assets(), style: m.prompt_editor_family_style(), production: m.prompt_editor_family_production() })[family],
    chains: chains.filter(chain => chain.split('.')[0] === family),
  })).filter(group => group.chains.length)

/** What a trial chain does, in the words the AI assistant settings already use for it. */
export const chainDescription = (chainKey: string, m: WebMessages): string => ({
  'conversation.general': m.agent_chain_conversation_general_description(),
  'writing.screenplay': m.agent_chain_writing_screenplay_description(),
  'writing.storyboard': m.agent_chain_writing_storyboard_description(),
} as Record<string, string>)[chainKey] ?? ''

/**
 * The chains a studio trial may run. A trial is a conversation with no canvas behind it, so chains
 * that need a project, a node form or a canvas to write back to stay out. Kept in step with the server.
 */
export const TRIAL_CHAINS = ['conversation.general', 'writing.screenplay', 'writing.storyboard'] as const
