import { useQuery } from '@tanstack/react-query'
import { chainAccepts, type ChainCatalogEntry, type ChainKey } from '@mina/contracts/modules/agent/chain'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@mina/ui/components/command'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { getAgentChainCatalog } from '../api/agent-client'
import { agentKeys } from '../api/chat-keys'
import { useAgentChatUiStore } from '../store/agent-chat-ui-store'

interface AgentChainPickerProps {
  className?: string
  onSelect?: () => void
}

export const agentChainPickerClassNames = {
  command: 'w-[min(23rem,calc(100vw_-_3rem))] rounded-md! border border-border bg-popover p-0 text-foreground shadow-floating [&_[data-slot=command-input-wrapper]]:border-b [&_[data-slot=command-input-wrapper]]:border-border [&_[data-slot=command-input-wrapper]]:p-2 [&_[data-slot=input-group]]:h-9! [&_[data-slot=input-group]]:rounded-md! [&_[data-slot=input-group]]:border-border [&_[data-slot=input-group]]:bg-popover [&_[data-slot=input-group]]:shadow-none!',
  description: 'line-clamp-2 text-xs leading-5 text-muted-foreground',
  group: 'p-0 text-foreground **:[[cmdk-group-heading]]:border-b **:[[cmdk-group-heading]]:border-border **:[[cmdk-group-heading]]:px-3 **:[[cmdk-group-heading]]:py-2 **:[[cmdk-group-heading]]:text-micro **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground',
  input: 'text-sm placeholder:text-foreground-quaternary',
  item: 'group/chain relative items-start gap-3 rounded-none bg-popover px-3 py-2.5 outline-none transition-colors data-selected:!bg-transparent hover:!bg-surface-container-low data-selected:hover:!bg-surface-container-low',
  itemBorder: 'border-t border-border first:border-t-0',
  list: 'max-h-72 py-0',
  statusDot: 'mt-2 size-2 flex-none rounded-full bg-foreground-faint ring-2 ring-popover transition-colors group-data-[checked=true]/chain:bg-primary group-data-[selected=true]/chain:bg-muted-foreground',
  title: 'truncate text-sm font-medium leading-5 text-foreground',
}

const messageByKey = (m: WebMessages, key: string): string => {
  const candidate = (m as unknown as Record<string, unknown>)[key]
  return typeof candidate === 'function' ? (candidate as () => string)() : key
}

const chainSearchAliases: Partial<Record<ChainKey, string[]>> = {
  'assets.curation': ['asset curation', 'assets', 'asset', 'story assets', '资产', '整理', '故事资产'],
  'assets.extract': ['script asset extraction', 'extract assets', 'assets', 'script', 'novel', '资产', '抽取', '剧本资产'],
  'conversation.general': ['chat', 'general chat', 'conversation', 'assistant', '通用', '对话', '聊天'],
  'production.single_shot': ['single shot', 'single video shot', 'video', 'production', '单镜', '单镜视频', '视频'],
  'production.storyboard_to_video': ['storyboard to video', 'storyboard video', 'video', 'production', '分镜表转视频', '分镜表', '分镜', '视频'],
  'style.bind': ['style binding', 'style', 'visual style', '风格', '风格绑定'],
  'writing.novel': ['novel writing', 'novel', 'writing', 'fiction', '小说', '小说创作'],
  'writing.screenplay': ['screenplay writing', 'screenplay', 'script', 'writing', '剧本', '剧本创作'],
  'writing.storyboard': ['storyboard writing', 'storyboard', 'writing', '分镜表', '分镜', '分镜表创作'],
}

const uniqueSearchTokens = (tokens: string[]) => {
  const seen = new Set<string>()
  return tokens
    .map((token) => token.trim())
    .filter((token) => {
      const normalized = token.toLocaleLowerCase()
      if (!token || seen.has(normalized)) {
        return false
      }
      seen.add(normalized)
      return true
    })
}

export const agentChainSearchKeywords = (
  chain: Pick<ChainCatalogEntry, 'family' | 'key' | 'resultKind'>,
  title: string,
  description: string,
): string[] => uniqueSearchTokens([
  title,
  description,
  chain.key,
  chain.key.replace(/[._]/g, ' '),
  chain.family,
  chain.resultKind,
  ...(chainSearchAliases[chain.key] ?? []),
])

export function AgentChainPicker({ className, onSelect }: AgentChainPickerProps) {
  const m = useMessages()
  const chainKey = useAgentChatUiStore((state) => state.chainKey)
  const setChainKey = useAgentChatUiStore((state) => state.setChainKey)
  const catalogQuery = useQuery({
    queryFn: async () => (await getAgentChainCatalog()).items,
    queryKey: agentKeys.chains(),
    staleTime: 10 * 60_000,
  })
  // Only chains that work on the canvas: a node form chain runs in its node's own conversation.
  const chains = (catalogQuery.data ?? []).filter((chain) => chainAccepts(chain, 'canvas'))
  if (chains.length === 0) {
    return null
  }

  return (
    <Command
      className={cn(
        agentChainPickerClassNames.command,
        className,
      )}
      value={chainKey}
    >
      <CommandInput className={agentChainPickerClassNames.input} placeholder={m.workflow_canvas_agent_command_placeholder()} />
      <CommandList className={agentChainPickerClassNames.list}>
        <CommandEmpty>{m.workflow_canvas_agent_command_empty()}</CommandEmpty>
        <CommandGroup className={agentChainPickerClassNames.group} value="agent-chain-picker">
          {chains.map((chain) => {
            const selected = chain.key === chainKey
            const title = messageByKey(m, chain.titleMessageKey)
            const description = messageByKey(m, chain.descriptionMessageKey)
            return (
              <CommandItem
                className={cn(agentChainPickerClassNames.item, agentChainPickerClassNames.itemBorder)}
                data-checked={selected ? 'true' : undefined}
                key={chain.key}
                keywords={agentChainSearchKeywords(chain, title, description)}
                onSelect={() => {
                  setChainKey(chain.key as ChainKey)
                  onSelect?.()
                }}
                value={chain.key}
              >
                <span className={agentChainPickerClassNames.statusDot} />
                <span className="grid min-w-0 gap-0.5">
                  <span className={agentChainPickerClassNames.title}>{title}</span>
                  <span className={agentChainPickerClassNames.description}>
                    {description}
                  </span>
                </span>
              </CommandItem>
            )
          })}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}

/** Shows the bound chain and opens the same picker the `/` shortcut opens. */
/**
 * The chain a workbench stage runs, shown as a plain label. Stages are
 * a standardized pipeline: the step decides the chain, so there is
 * nothing to pick and no affordance suggesting otherwise.
 */
export function AgentStageChainLabel({ chainKey: fixedChainKey }: { chainKey?: ChainKey | undefined }) {
  const m = useMessages()
  const selectedChainKey = useAgentChatUiStore((state) => state.chainKey)
  const chainKey = fixedChainKey ?? selectedChainKey
  const catalogQuery = useQuery({
    queryFn: async () => (await getAgentChainCatalog()).items,
    queryKey: agentKeys.chains(),
    staleTime: 10 * 60_000,
  })
  const activeChain = catalogQuery.data?.find((chain) => chain.key === chainKey)
  if (!activeChain) {
    return null
  }
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 px-1.5 py-0.5 text-xs text-muted-foreground">
      <span aria-hidden className="size-1.5 flex-none rounded-full bg-foreground" />
      <span className="truncate">{messageByKey(m, activeChain.titleMessageKey)}</span>
    </span>
  )
}

export function AgentSelectedChainChip({ onOpen }: { onOpen?: (() => void) | undefined }) {
  const m = useMessages()
  const chainKey = useAgentChatUiStore((state) => state.chainKey)
  const catalogQuery = useQuery({
    queryFn: async () => (await getAgentChainCatalog()).items,
    queryKey: agentKeys.chains(),
    staleTime: 10 * 60_000,
  })
  const activeChain = catalogQuery.data?.find((chain) => chain.key === chainKey)
  const label = activeChain ? messageByKey(m, activeChain.titleMessageKey) : m.workflow_canvas_agent_command()
  return (
    <button
      aria-label={m.workflow_canvas_agent_command()}
      className="inline-flex min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      onClick={onOpen}
      type="button"
    >
      <span aria-hidden className="size-1.5 flex-none rounded-full bg-foreground" />
      <span className="truncate">{label}</span>
    </button>
  )
}
