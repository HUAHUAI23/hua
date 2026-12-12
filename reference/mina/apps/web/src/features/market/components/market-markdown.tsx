import { Streamdown } from 'streamdown'

import { cn } from '@mina/ui/lib/utils'

import { agentMarkdownSecurityProps } from '../../chat-core/domain/agent-markdown-security'

/**
 * Seller-written markdown (descriptions, example replies) as buyers, sellers and reviewers all see it.
 * Headings stay below the page title, so they read as section labels rather than new pages.
 */
export function MarketMarkdown({ children, className }: { children: string; className?: string }) {
  return <div className={cn(
    'min-w-0 text-sm leading-7 text-foreground',
    '[&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mt-4 [&_h3]:mb-1.5 [&_h3]:text-sm [&_h3]:font-semibold [&_h4]:text-sm [&_h4]:font-semibold',
    '[&_p]:my-2.5 [&_ul]:my-2.5 [&_ol]:my-2.5 [&_li]:my-1 [&_li]:leading-6 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
    // Links render as buttons behind the link-safety prompt, so they are matched by Streamdown's own marker.
    '[&_[data-streamdown=link]]:text-foreground [&_[data-streamdown=link]]:decoration-foreground-faint [&_[data-streamdown=link]]:underline-offset-2 [&_[data-streamdown=link]]:hover:decoration-foreground',
    '[&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-foreground-secondary',
    '[&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-xs',
    className)}>
    <Streamdown {...agentMarkdownSecurityProps} mode="static" controls={false}>{children}</Streamdown>
  </div>
}
