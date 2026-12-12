import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import { Kbd } from '@mina/ui/components/kbd'

import { useMessages } from '../../../app/i18n-provider'

interface KeyboardGuideDialogProps {
  onOpenChange(open: boolean): void
  open: boolean
}

/** `'|'` renders as a separator, for a row where either modifier works. */
const ALTERNATIVE = '|'

interface Shortcut {
  action: string
  keys?: string[] | undefined
  text?: string | undefined
}

interface ShortcutGroup {
  rows: Shortcut[]
  title: string
}

function Keys({ keys, text }: { keys?: string[] | undefined; text?: string | undefined }) {
  return (
    <span className="flex flex-wrap items-center justify-end gap-1 text-right">
      {keys?.map((key, index) =>
        key === ALTERNATIVE ? (
          <span aria-hidden="true" className="text-foreground-quaternary" key={`alt-${index}`}>/</span>
        ) : (
          <Kbd className="text-micro" key={key}>{key}</Kbd>
        ),
      )}
      {text ? <span className="text-caption text-foreground-secondary">{text}</span> : null}
    </span>
  )
}

/**
 * Everything the canvas responds to, grouped by what the user is trying to
 * do. Two dense columns rather than one long list: the whole set fits on one
 * screen, which is what makes a reference like this worth opening.
 */
export function KeyboardGuideDialog({ onOpenChange, open }: KeyboardGuideDialogProps) {
  const m = useMessages()
  const [isMac, setIsMac] = useState(false)

  useEffect(() => {
    setIsMac(navigator.userAgent.includes('Mac'))
  }, [])

  const cmd = isMac ? '⌘' : 'Ctrl'

  const columns: ShortcutGroup[][] = [
    [
      {
        rows: [
          { action: m.keyboard_guide_move_pan_scroll(), text: m.keyboard_guide_move_pan_scroll_how() },
          { action: m.keyboard_guide_move_pan_drag(), text: m.keyboard_guide_move_pan_drag_how() },
          { action: m.keyboard_guide_move_pan_space(), keys: ['Space'], text: m.keyboard_guide_move_pan_space_how() },
          { action: m.keyboard_guide_move_zoom_scroll(), keys: [cmd], text: m.keyboard_guide_move_zoom_scroll_how() },
          { action: m.keyboard_guide_move_zoom_in(), keys: [cmd, '+'] },
          { action: m.keyboard_guide_move_zoom_out(), keys: [cmd, '−'] },
          { action: m.keyboard_guide_move_fit(), keys: ['⇧', 'F'] },
          { action: m.keyboard_guide_move_zoom_exact(), text: m.keyboard_guide_move_zoom_exact_how() },
        ],
        title: m.keyboard_guide_group_move(),
      },
      {
        rows: [
          { action: m.keyboard_guide_select_open(), text: m.keyboard_guide_select_open_how() },
          { action: m.keyboard_guide_select_box(), text: m.keyboard_guide_select_box_how() },
          { action: m.keyboard_guide_select_add_box(), keys: [cmd, ALTERNATIVE, '⇧'], text: m.keyboard_guide_select_add_box_how() },
          { action: m.keyboard_guide_select_add_click(), keys: [cmd, ALTERNATIVE, '⇧'], text: m.keyboard_guide_select_add_click_how() },
          { action: m.keyboard_guide_select_clear(), text: m.keyboard_guide_select_clear_how() },
        ],
        title: m.keyboard_guide_group_select(),
      },
    ],
    [
      {
        rows: [
          { action: m.keyboard_guide_edit_undo(), keys: [cmd, 'Z'] },
          { action: m.keyboard_guide_edit_redo(), keys: [cmd, '⇧', 'Z'] },
          { action: m.keyboard_guide_edit_delete(), keys: ['Backspace', ALTERNATIVE, 'Delete'] },
          { action: m.keyboard_guide_edit_move(), text: m.keyboard_guide_edit_move_how() },
          { action: m.keyboard_guide_edit_connect(), text: m.keyboard_guide_edit_connect_how() },
          { action: m.keyboard_guide_edit_add(), text: m.keyboard_guide_edit_add_how() },
        ],
        title: m.keyboard_guide_group_edit(),
      },
      {
        rows: [
          { action: m.keyboard_guide_chat_send(), keys: ['Enter'] },
          { action: m.keyboard_guide_chat_newline(), keys: ['⇧', 'Enter'] },
          { action: m.keyboard_guide_chat_command(), keys: ['/'] },
          { action: m.keyboard_guide_chat_escape(), keys: ['Esc'] },
        ],
        title: m.keyboard_guide_group_chat(),
      },
    ],
  ]

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="grid max-h-[min(40rem,90dvh)] w-[min(52rem,94vw)] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 max-w-none! sm:max-w-none!"
        showCloseButton={false}
      >
        <header className="flex h-12 flex-none items-center justify-between gap-3 border-b border-border px-4">
          <DialogHeader className="min-w-0 gap-0">
            <DialogTitle className="truncate text-sm font-semibold">{m.keyboard_guide_title()}</DialogTitle>
            <DialogDescription className="sr-only">{m.keyboard_guide_subtitle()}</DialogDescription>
          </DialogHeader>
          <DialogClose
            aria-label={m.keyboard_guide_close()}
            className="inline-flex size-7 flex-none items-center justify-center rounded-md border border-transparent text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <X aria-hidden="true" className="size-4" />
          </DialogClose>
        </header>

        <div className="min-h-0 overflow-y-auto px-6 py-6">
          <div className="grid gap-x-12 gap-y-8 sm:grid-cols-2">
            {columns.map((column, columnIndex) => (
              <div className="flex flex-col gap-8" key={columnIndex}>
                {column.map((group) => (
                  <section key={group.title}>
                    <h3 className="m-0 mb-2 font-mono text-micro font-semibold uppercase tracking-[0.14em] text-foreground-quaternary">
                      {group.title}
                    </h3>
                    <dl className="m-0 flex flex-col">
                      {group.rows.map((row) => (
                        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-1.5" key={row.action}>
                          <dt className="min-w-0 flex-1 text-sm text-foreground">{row.action}</dt>
                          <dd className="m-0 flex-none">
                            <Keys keys={row.keys} text={row.text} />
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                ))}
              </div>
            ))}
          </div>

          <p className="m-0 mt-8 border-t border-border pt-4 text-xs leading-relaxed text-foreground-quaternary">
            {m.keyboard_guide_note()}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  )
}
