import { useQuery } from '@tanstack/react-query'
import type { HelpLocale } from '@mina/contracts/modules/product-help'

import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@mina/ui/components/sheet'
import { Skeleton } from '@mina/ui/components/skeleton'

import { getErrorMessage } from '../../../lib/http'
import { ChatMarkdown } from '../../chat-core/components/ChatMarkdown'
import { getHelpArticle, helpKeys } from '../api/help.client'
import { useHelpStore } from '../hooks/help-store'

/** A cited source opens as the whole article, never a snippet of it. */
export function HelpArticleReader({ locale }: { locale: HelpLocale }) {
  const key = useHelpStore(state => state.article)
  const readArticle = useHelpStore(state => state.readArticle)
  const article = useQuery({ queryKey: helpKeys.article(key ?? '', locale), queryFn: () => getHelpArticle(key!, locale), enabled: Boolean(key) })
  return <Sheet open={Boolean(key)} onOpenChange={open => { if (!open) readArticle(undefined) }}>
    <SheetContent side="right" className="w-full gap-0 overflow-y-auto sm:max-w-xl">
      <SheetHeader><SheetTitle>{article.data?.title ?? ''}</SheetTitle></SheetHeader>
      <div className="px-4 pb-6">
        {article.isPending ? <Skeleton className="h-48" /> : null}
        {article.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(article.error)}</p> : null}
        {article.data ? <ChatMarkdown text={article.data.body} className="text-sm" /> : null}
      </div>
    </SheetContent>
  </Sheet>
}
