import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { HelpArticleKeySchema, type AdminHelpArticle, type HelpArea, type HelpLocale } from '@mina/contracts/modules/product-help'
import { Archive, ArchiveRestore, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { useAdminAccess } from '../../../admin/hooks/use-admin-access'
import { createHelpArticle, helpAdminKeys, listHelpArticles, saveHelpArticleRevision, setHelpArticleArchived } from '../../api/help-admin.client'
import { areaLabel, HELP_AREAS, HELP_LOCALES, localeLabel } from './help-admin-shared'

interface Draft { title: string; summary: string; body: string; areas: HelpArea[] }
const draftOf = (article: AdminHelpArticle | undefined, locale: HelpLocale): Draft => {
  const revision = article?.revisions.find(entry => entry.locale === locale)
  return { title: revision?.title ?? '', summary: revision?.summary ?? '', body: revision?.body ?? '', areas: revision?.areas ?? [] }
}

/** Help articles, one per key, written per language. Saving makes a version; publishing is its own page. */
export function AdminHelpArticlesPage() {
  const m = useMessages()
  const allowed = useAdminAccess().operate
  const queryClient = useQueryClient()
  const articles = useQuery({ queryKey: helpAdminKeys.articles(), queryFn: listHelpArticles, enabled: allowed })
  const [selected, setSelected] = useState<string>()
  const [locale, setLocale] = useState<HelpLocale>('zh-Hans')
  const [newKey, setNewKey] = useState('')
  const article = articles.data?.find(item => item.id === selected) ?? articles.data?.[0]
  const [draft, setDraft] = useState<Draft>(() => draftOf(article, locale))
  useEffect(() => { setDraft(draftOf(article, locale)) }, [article?.id, article?.revisions, locale])

  const replace = (next: AdminHelpArticle) => queryClient.setQueryData(helpAdminKeys.articles(), (items: AdminHelpArticle[] | undefined) =>
    items?.some(item => item.id === next.id) ? items.map(item => item.id === next.id ? next : item) : [...(items ?? []), next])
  const create = useMutation({
    mutationFn: () => createHelpArticle(newKey.trim()),
    onSuccess: next => { replace(next); setSelected(next.id); setNewKey('') },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const save = useMutation({
    mutationFn: () => saveHelpArticleRevision(article!.id, { locale, ...draft, baseVersion: article!.revisions.find(entry => entry.locale === locale)?.version ?? 0 }),
    onSuccess: next => { replace(next); toast.success(m.help_admin_saved()) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const archive = useMutation({
    mutationFn: () => setHelpArticleArchived(article!.id, !article!.archived),
    onSuccess: replace,
    onError: error => toast.error(getErrorMessage(error)),
  })

  const saved = draftOf(article, locale)
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft)
  const keyValid = HelpArticleKeySchema.safeParse(newKey).success

  return <AdminPageShell access="operate" title={m.help_admin_articles_title()}>
    {articles.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(articles.error)}</p> : null}
    {articles.isPending && allowed ? <Skeleton className="h-96" /> : null}
    {articles.data ? <div className="grid min-h-0 gap-5 md:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="grid content-start gap-2">
        <form className="flex gap-1.5" onSubmit={event => { event.preventDefault(); if (keyValid) create.mutate() }}>
          <Input value={newKey} placeholder={m.help_admin_article_key()} aria-label={m.help_admin_article_key()} onChange={event => setNewKey(event.target.value.toLowerCase())} className="h-8 text-sm" />
          <Button type="submit" size="icon-sm" variant="outline" aria-label={m.help_admin_article_create()} disabled={!keyValid || create.isPending}><Plus /></Button>
        </form>
        <nav className="grid gap-0.5">
          {articles.data.map(item => <button key={item.id} type="button" onClick={() => setSelected(item.id)}
            className={cn('grid gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-accent', item.id === article?.id && 'bg-accent', item.archived && 'opacity-60')}>
            <span className="truncate text-sm">{item.revisions.find(entry => entry.locale === 'zh-Hans')?.title ?? item.revisions[0]?.title ?? item.key}</span>
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <span className="truncate font-mono">{item.key}</span>
              {item.unpublishedLocales.length ? <span aria-label={m.help_admin_unpublished()} title={m.help_admin_unpublished()} className="size-1.5 shrink-0 rounded-full bg-warning" /> : null}
            </span>
          </button>)}
        </nav>
      </aside>
      {article ? <section className="grid min-w-0 content-start gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm">{article.key}</span>
          {article.archived ? <Badge variant="secondary">{m.help_admin_archived()}</Badge> : null}
          {article.unpublishedLocales.includes(locale) ? <Badge variant="outline">{m.help_admin_unpublished()}</Badge> : null}
          <Tabs value={locale} onValueChange={value => setLocale(value as HelpLocale)} className="ml-auto">
            <TabsList>{HELP_LOCALES.map(entry => <TabsTrigger key={entry} value={entry}>{localeLabel(m, entry)}</TabsTrigger>)}</TabsList>
          </Tabs>
          <Button size="sm" variant="ghost" onClick={() => archive.mutate()} disabled={archive.isPending}>
            {article.archived ? <ArchiveRestore /> : <Archive />}{article.archived ? m.help_admin_unarchive() : m.help_admin_archive()}
          </Button>
        </div>
        <Input value={draft.title} placeholder={m.help_admin_article_title()} aria-label={m.help_admin_article_title()} onChange={event => setDraft({ ...draft, title: event.target.value })} />
        <Input value={draft.summary} placeholder={m.help_admin_article_summary()} aria-label={m.help_admin_article_summary()} onChange={event => setDraft({ ...draft, summary: event.target.value })} />
        <div className="flex flex-wrap gap-1" role="group" aria-label={m.help_admin_article_areas()}>
          {HELP_AREAS.map(area => {
            const on = draft.areas.includes(area)
            return <button key={area} type="button" aria-pressed={on}
              onClick={() => setDraft({ ...draft, areas: on ? draft.areas.filter(entry => entry !== area) : [...draft.areas, area] })}
              className={cn('rounded-full border px-2 py-0.5 text-xs', on ? 'border-foreground bg-foreground text-background' : 'border-border text-foreground-secondary hover:bg-accent')}>
              {areaLabel(m, area)}
            </button>
          })}
        </div>
        <Textarea value={draft.body} aria-label={m.help_admin_article_body()} placeholder={m.help_admin_article_body()}
          onChange={event => setDraft({ ...draft, body: event.target.value })} className="min-h-[28rem] font-mono text-sm leading-6" />
        <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t border-border bg-surface-container-lowest py-3">
          {dirty ? <span className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />{m.help_admin_unsaved()}</span> : null}
          <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => setDraft(saved)}>{m.help_admin_discard()}</Button>
          <Button disabled={!dirty || !draft.title.trim() || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.help_admin_save()}
          </Button>
        </div>
      </section> : <p className="m-0 text-sm text-muted-foreground">{m.help_admin_no_articles()}</p>}
    </div> : null}
  </AdminPageShell>
}
