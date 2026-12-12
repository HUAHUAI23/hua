import { memo } from 'react'
import { defaultRemarkPlugins, Streamdown } from 'streamdown'
import { cn } from '@mina/ui/lib/utils'

import { agentMarkdownSecurityProps } from '../domain/agent-markdown-security'
import { remarkCjkEmphasis } from '../domain/cjk-emphasis'

const remarkPlugins = [...Object.values(defaultRemarkPlugins), remarkCjkEmphasis]

// A full-page conversation reads at the page body scale (14/28), headings stepping 16/14/14.
const pageClassName = [
  'grid min-w-0 gap-3 text-sm leading-7 break-words text-foreground [overflow-wrap:anywhere]',
  '[&_p]:m-0 [&_h1]:mt-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mt-2 [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_h4]:text-sm [&_h4]:font-semibold',
  '[&_ul]:m-0 [&_ul]:grid [&_ul]:list-disc [&_ul]:gap-1 [&_ul]:pl-5 [&_ol]:m-0 [&_ol]:grid [&_ol]:list-decimal [&_ol]:gap-1 [&_ol]:pl-5',
  '[&_blockquote]:m-0 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-foreground-secondary',
  '[&_hr]:border-border [&_table]:w-full [&_table]:text-xs [&_th]:border-b [&_th]:border-border [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_td]:border-b [&_td]:border-border-subtle [&_td]:px-2 [&_td]:py-1.5',
  '[&_:not(pre)>code]:rounded-sm [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-xs',
  '[&_[data-streamdown=code-block]]:my-1 [&_[data-streamdown=code-block]]:overflow-hidden [&_[data-streamdown=code-block]]:rounded-sm [&_[data-streamdown=code-block]]:border [&_[data-streamdown=code-block]]:border-border',
  '[&_[data-streamdown=code-block-body]]:bg-muted [&_[data-streamdown=code-block-body]]:text-xs [&_[data-streamdown=code-block-body]]:leading-5',
  '[&_[data-streamdown=link]]:text-foreground [&_[data-streamdown=link]]:underline [&_[data-streamdown=link]]:decoration-foreground-faint [&_[data-streamdown=link]]:underline-offset-2 [&_[data-streamdown=link]]:hover:decoration-foreground',
].join(' ')

/**
 * Model-written Markdown for page-sized conversations, through the shared link and element
 * safety policy. `streaming` animates the caret while tokens arrive.
 */
export const ChatMarkdown = memo(function ChatMarkdown({ text, streaming = false, className }: { text: string; streaming?: boolean; className?: string }) {
  return <div className={cn(pageClassName, className)} dir="auto">
    <Streamdown
      {...agentMarkdownSecurityProps}
      caret="circle"
      controls={{ code: { copy: true, download: false }, mermaid: false, table: { copy: true, download: false, fullscreen: false } }}
      isAnimating={streaming}
      mode={streaming ? 'streaming' : 'static'}
      remarkPlugins={remarkPlugins}
    >
      {text}
    </Streamdown>
  </div>
})
