import { useEffect, useRef, useState } from 'react'
import { Loader2, Plus, Upload } from 'lucide-react'
import { Button } from '@mina/ui/components/button'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { usePromptPackages } from '../hooks/use-prompt-packages'
import { CreatePromptPackageDialog } from './prompt-packages/CreatePromptPackageDialog'
import { EditPromptPackageDialog } from './prompt-packages/EditPromptPackageDialog'
import { NewPromptPackageCard, PromptPackageCard } from './prompt-packages/PromptPackageCard'
import { PromptPackageEditor } from './prompt-packages/PromptPackageEditor'
import { MarketContentDialog } from '../../market/components/market-content-dialog'
import { Link } from '@tanstack/react-router'

export function PromptPackagesSection({ autoCreate = false, onAutoCreateOpened }: {
  /** Open the new-package dialog once on arrival (from the market's "nothing to list yet"). */
  autoCreate?: boolean
  onAutoCreateOpened?: (() => void) | undefined
} = {}) {
  const { messages: m } = useI18n()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [editingPackageId, setEditingPackageId] = useState<string | undefined>(undefined)
  const [error, setError] = useState<unknown>()
  const [selectedPackageId, setSelectedPackageId] = useState<string | undefined>(undefined)
  const {
    activate,
    deactivate,
    create,
    exportFile,
    importFile,
    packages,
    packagesQuery,
    remove,
    update,
  } = usePromptPackages()
  const ownPackages = packages.filter((item) => !item.market)
  const purchased = packages.filter((item) => item.market)
  const [reading, setReading] = useState<{ id: string; title: string; purchaseId?: string | undefined }>()
  const openPackage = (id: string) => {
    const market = packages.find((item) => item.id === id)?.market
    if (market) setReading({ id: market.listingId, title: market.title, ...(market.purchaseId ? { purchaseId: market.purchaseId } : {}) })
    else setSelectedPackageId(id)
  }
  const selectedPackage = packages.find((item) => item.id === selectedPackageId && !item.market)
  const editingPackage = packages.find((item) => item.id === editingPackageId)

  useEffect(() => {
    if (!autoCreate) return
    setCreateOpen(true)
    onAutoCreateOpened?.()
  }, [autoCreate])

  useEffect(() => {
    if (selectedPackageId && packages.length > 0 && !selectedPackage) {
      setSelectedPackageId(undefined)
    }
  }, [packages, selectedPackage, selectedPackageId])

  useEffect(() => {
    if (editingPackageId && packages.length > 0 && !editingPackage) {
      setEditingPackageId(undefined)
    }
  }, [editingPackage, editingPackageId, packages])

  const runPackageAction = async (action: () => Promise<void>) => {
    setError(undefined)
    try {
      await action()
    } catch (err) {
      setError(err)
    }
  }

  const handleImport = async (file: File) => {
    await runPackageAction(async () => {
      const item = await importFile(file)
      setSelectedPackageId(item.id)
    })
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  if (selectedPackage) {
    return <PromptPackageEditor activePackage={selectedPackage} onBack={() => setSelectedPackageId(undefined)} />
  }

  return (
    <section className="grid gap-3">
      {/* The same header rhythm as the projects board: secondary action first, the primary ink one last. */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="grid min-w-0 gap-1">
          {/* The tab already names the section; the heading stays for assistive technology. */}
          <h2 className="sr-only">{m.agent_settings_prompt_packages_title()}</h2>
          <p className="m-0 max-w-2xl text-xs leading-5 text-muted-foreground">{m.agent_settings_prompt_packages_hint()}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button onClick={() => fileInputRef.current?.click()} type="button" variant="outline">
            <Upload aria-hidden size={16} />
            {m.agent_settings_prompt_package_import()}
          </Button>
          <Button onClick={() => setCreateOpen(true)} type="button">
            <Plus aria-hidden size={16} />
            {m.agent_settings_prompt_package_create()}
          </Button>
          <input
            accept="application/json,.json"
            className="sr-only"
            onChange={(event) => {
              const [file] = event.target.files ? [...event.target.files] : []
              if (file) {
                void handleImport(file)
              }
            }}
            ref={fileInputRef}
            tabIndex={-1}
            type="file"
          />
        </div>
      </header>
      {error ? <p className="m-0 text-xs text-destructive">{getErrorMessage(error, m.agent_settings_save_failed())}</p> : null}
      {packagesQuery.isLoading ? (
        <p className="m-0 flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 aria-hidden className="size-3.5 animate-spin" />
          {m.agent_settings_loading()}
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {ownPackages.map((item) => (
          <PromptPackageCard
            item={item}
            key={item.id}
            onActivate={(id) => void runPackageAction(() => activate(id))}
            onDeactivate={(id) => void runPackageAction(() => deactivate(id))}
            onDelete={(id) => void runPackageAction(() => remove(id))}
            onEdit={openPackage}
            onEditInfo={setEditingPackageId}
            onExport={(id) => void runPackageAction(() => exportFile(id))}
          />
        ))}
        <NewPromptPackageCard onClick={() => setCreateOpen(true)} />
      </div>
      {purchased.length ? <section className="grid gap-3 pt-2" aria-labelledby="prompt-packages-purchased">
        <div className="flex items-end justify-between gap-3">
          <h3 id="prompt-packages-purchased" className="m-0 text-sm font-semibold">{m.market_purchased_group()}</h3>
          <Link to="/account/market/purchases" className="text-xs text-muted-foreground hover:text-foreground">{m.market_purchases_title()}</Link>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {purchased.map((item) => (
            <PromptPackageCard
              item={item}
              key={item.id}
              onActivate={(id) => void runPackageAction(() => activate(id))}
              onDeactivate={(id) => void runPackageAction(() => deactivate(id))}
              onDelete={(id) => void runPackageAction(() => remove(id))}
              onEdit={openPackage}
              onEditInfo={() => {}}
              onExport={() => {}}
            />
          ))}
        </div>
      </section> : null}
      {reading ? <MarketContentDialog listing={reading} open onClose={() => setReading(undefined)} /> : null}
      <CreatePromptPackageDialog
        onCreate={async (input) => create(input)}
        onCreated={setSelectedPackageId}
        onOpenChange={setCreateOpen}
        open={createOpen}
      />
      <EditPromptPackageDialog
        item={editingPackage}
        onOpenChange={(open) => {
          if (!open) {
            setEditingPackageId(undefined)
          }
        }}
        onUpdate={async (id, input) => {
          await update(id, input)
        }}
        open={Boolean(editingPackage)}
      />
    </section>
  )
}
