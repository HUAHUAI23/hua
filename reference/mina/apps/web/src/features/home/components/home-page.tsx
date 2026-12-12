import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Copy,
  FileText,
  Film,
  Image as ImageIcon,
  Layers,
  Palette,
  Play,
  Send,
  WandSparkles,
} from 'lucide-react'

import { BrandWordmark } from '../../../app/brand-wordmark'
import { LocaleSwitcher } from '../../../app/locale-switcher'
import { useMessages } from '../../../app/i18n-provider'
import type { WebMessages } from '../../../lib/i18n-messages'
import { useAuth } from '../../auth/components/auth-provider'

const pageWidthClassName = 'mx-auto w-full max-w-[80rem] px-6 max-md:px-4'
const primaryLinkClassName =
  'inline-flex h-11 items-center justify-center gap-2 rounded-full bg-foreground px-6 text-sm font-medium text-background transition-colors hover:bg-foreground/90 focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none'

function Brand() {
  return (
    <Link
      className="inline-flex items-center rounded-sm text-foreground transition-colors hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
      to="/"
    >
      <BrandWordmark />
    </Link>
  )
}

function HomeHeader({ m }: { m: WebMessages }) {
  return (
    <header className="sticky top-0 z-30 bg-background">
      <div className={`${pageWidthClassName} flex h-20 items-center justify-between gap-6`}>
        <Brand />

        <nav aria-label={m.app_nav_label()} className="flex items-center gap-8 max-lg:hidden">
          <a
            className="rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
            href="#workflow"
          >
            {m.home_nav_workflow()}
          </a>
          <a
            className="rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
            href="#principles"
          >
            {m.home_nav_principles()}
          </a>
        </nav>

        <div className="flex flex-none items-center">
          <LocaleSwitcher className="[&>svg]:hidden" compact />
        </div>
      </div>
    </header>
  )
}

/**
 * The showcase used to be one hand-built canvas followed by five screenshots.
 * Screenshots aged with every UI change, carried their own type sizes and
 * shadows onto the page, and could not follow the theme. Every slide is now
 * composed the way the first one is: cards floating on a canvas at staggered
 * offsets, skeleton bars wherever the real screen would show prose, and one
 * accent per slide. These are portraits of a stage of the work, not pixel
 * copies of a screen — a homepage wants the shape of the thing.
 */

const brandGlyphClassName = 'grid size-6 flex-none place-items-center rounded-sm bg-foreground text-background'
const cardClassName = 'rounded-md border border-border bg-background'
const canvasClassName = 'relative isolate bg-sidebar p-6 max-sm:p-3'
const canvasGridClassName = 'grid grid-cols-12 gap-4 max-sm:gap-2'
const cardTitleClassName = 'flex items-center gap-2 text-caption font-medium text-foreground'
const chipClassName = 'inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-micro text-muted-foreground'

/** A line of body text, at the weight the real screen would put there. */
function Bar({ className = '', width }: { className?: string; width: string }) {
  return <span className={`block h-2 rounded-full bg-surface-container-high ${className}`} style={{ width }} />
}

/**
 * The canvas the product actually draws on: a dot grid, and — where a slide's
 * content runs past the frame — a fade that says "this continues" instead of
 * letting a row look severed.
 */
function CanvasTexture({ fade = false }: { fade?: boolean }) {
  return (
    <>
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-20 opacity-70"
        style={{ backgroundImage: 'radial-gradient(var(--canvas-dot) 1px, transparent 1px)', backgroundSize: '22px 22px' }}
      />
      {fade ? <div aria-hidden="true" className="absolute inset-x-0 bottom-0 z-20 h-20 bg-gradient-to-b from-transparent to-sidebar" /> : null}
    </>
  )
}

/**
 * Context running between the nodes. The curves pass behind every card, so all
 * a viewer sees is the wire crossing the gaps — the shape of the connection
 * rather than a diagram of it.
 */
function FlowLines() {
  return (
    <svg aria-hidden="true" className="absolute inset-0 -z-10 size-full" preserveAspectRatio="none" viewBox="0 0 100 100">
      {[
        'M-2 30 C 14 30, 22 26, 36 27 S 60 33, 74 31 S 92 27, 102 28',
        'M-2 58 C 16 60, 24 66, 40 65 S 66 58, 80 60 S 96 64, 102 63',
        'M-2 84 C 20 86, 34 80, 52 82 S 80 88, 102 84',
      ].map((path) => (
        <path d={path} fill="none" key={path} stroke="var(--border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  )
}

/**
 * A frame that has rendered: dusk, a horizon, figures against the haze. Four
 * variants, because a wall of identical thumbnails reads as a placeholder and
 * a wall of different ones reads as an episode.
 */
const sceneVariants = [
  { disc: { size: 15, x: 17, y: 15 }, figures: [{ height: 34, width: 8, x: 59 }, { height: 25, width: 6, x: 72 }], horizon: 30 },
  { disc: { size: 10, x: 71, y: 20 }, figures: [{ height: 29, width: 7, x: 20 }], horizon: 25 },
  { disc: { size: 19, x: 44, y: 10 }, figures: [{ height: 21, width: 6, x: 14 }, { height: 31, width: 8, x: 26 }, { height: 17, width: 5, x: 81 }], horizon: 36 },
  { disc: { size: 12, x: 28, y: 24 }, figures: [{ height: 38, width: 9, x: 66 }], horizon: 22 },
]

function SceneGlyph({ variant = 0 }: { variant?: number }) {
  const scene = sceneVariants[variant % sceneVariants.length]!

  return (
    <div aria-hidden="true" className="absolute inset-0">
      <div className="absolute inset-0 bg-gradient-to-b from-foreground via-foreground to-foreground-secondary" />
      <div className="absolute inset-x-0 h-[26%] bg-gradient-to-t from-background/30 to-transparent" style={{ bottom: `${scene.horizon}%` }} />
      <div
        className="absolute aspect-square rounded-full bg-background/25"
        style={{ left: `${scene.disc.x}%`, top: `${scene.disc.y}%`, width: `${scene.disc.size}%` }}
      />
      <div className="absolute inset-x-0 bottom-0 bg-foreground" style={{ height: `${scene.horizon}%` }} />
      {scene.figures.map((figure) => (
        <div
          className="absolute rounded-t-full bg-foreground"
          key={figure.x}
          style={{ bottom: `${scene.horizon - 1}%`, height: `${figure.height}%`, left: `${figure.x}%`, width: `${figure.width}%` }}
        />
      ))}
      {/* A lens falls off at the corners; the frame reads as one when it does too. */}
      <div className="absolute inset-0" style={{ background: 'radial-gradient(ellipse at 50% 45%, transparent 40%, rgb(0 0 0 / 34%) 100%)' }} />
    </div>
  )
}

function Bars({ widths }: { widths: string[] }) {
  return (
    <div className="grid gap-2.5">
      {widths.map((width, index) => (
        <Bar key={index} width={width} />
      ))}
    </div>
  )
}

function WindowChrome({ title, trailing }: { title: string; trailing: string }) {
  return (
    <div className="flex h-12 flex-none items-center justify-between gap-4 border-b border-border px-4">
      <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
        <span className={brandGlyphClassName}>
          <Clapperboard aria-hidden="true" size={13} />
        </span>
        <span className="truncate">{title}</span>
      </div>
      <span className="flex-none text-xs text-muted-foreground">{trailing}</span>
    </div>
  )
}

/**
 * The frame every slide shares: the cinematic wall, the dimming pass over it,
 * and an app window that stops at the bottom edge. `min-h-[34rem]` is the
 * floor the rail measures the first slide by; the rest are then pinned to that
 * measured height, so the window fills the frame on all six.
 */
function ShowcaseWindow({
  bodyClassName = '',
  children,
  label,
  title,
  trailing,
}: {
  bodyClassName?: string
  children: ReactNode
  label: string
  title: string
  trailing: string
}) {
  return (
    <div
      aria-label={label}
      className="relative isolate flex h-full flex-col overflow-hidden rounded-3xl bg-foreground px-3 pt-10 text-left sm:px-10 sm:pt-16"
      role="img"
    >
      <img alt="" aria-hidden="true" className="absolute inset-0 -z-20 size-full object-cover" decoding="async" loading="lazy" src="/images/mina-cinematic-wall.webp" />
      <div aria-hidden="true" className="absolute inset-0 -z-10 bg-foreground/55" />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-xl border border-b-0 border-border bg-background shadow-floating">
        <WindowChrome title={title} trailing={trailing} />
        <div className={`grid min-h-[34rem] flex-1 overflow-hidden ${bodyClassName}`}>{children}</div>
      </div>
    </div>
  )
}

function ScriptCard({ m }: { m: WebMessages }) {
  return (
    <div className={`col-span-5 mt-4 p-4 max-sm:col-span-12 max-sm:mt-0 ${cardClassName}`}>
      <div className={cardTitleClassName}>
        <FileText aria-hidden="true" className="text-muted-foreground" size={15} />
        <span>{m.home_preview_script_node()}</span>
      </div>
      <div className="mt-5 grid gap-2.5">
        <span className="h-2 w-4/5 rounded-full bg-surface-container-highest" />
        <span className="h-2 w-full rounded-full bg-surface-container-high" />
        <span className="h-2 w-11/12 rounded-full bg-surface-container-high" />
        <span className="h-2 w-3/5 rounded-full bg-surface-container-high" />
      </div>
      <div className="mt-5 border-l-2 border-primary pl-3 text-xs leading-5 text-muted-foreground">{m.home_preview_script_excerpt()}</div>
    </div>
  )
}

/**
 * The stand-in a generated sheet leaves behind before the render lands. The
 * character variants are the three ways the product actually shows one: a
 * turnaround, a pair in costume, and a single full-length look.
 */
const characterVariants = [
  [{ height: 46, width: 9 }, { height: 41, width: 8 }, { height: 37, width: 7 }],
  [{ height: 56, width: 11 }, { height: 46, width: 9 }],
  [{ height: 54, width: 30 }],
]

function AssetGlyph({ kind, variant = 0 }: { kind: 'character' | 'location' | 'prop'; variant?: number }) {
  if (kind === 'character') {
    const figures = characterVariants[variant % characterVariants.length]!

    return (
      <div className="absolute inset-0 flex items-end justify-center gap-[5%] pb-[11%]">
        {figures.map((figure, index) => (
          <div className="relative flex h-full flex-col justify-end" key={index} style={{ width: `${figure.width}%` }}>
            <span className="w-full rounded-full bg-foreground-faint" style={{ aspectRatio: '1', opacity: 1 - index * 0.16 }} />
            <span
              className="mt-[10%] w-full rounded-t-full bg-surface-container-highest"
              style={{ height: `${figure.height}%`, opacity: 1 - index * 0.16 }}
            />
            <span className="absolute -bottom-[6%] left-1/2 h-[5%] w-[150%] -translate-x-1/2 rounded-full bg-foreground-faint/40" />
          </div>
        ))}
      </div>
    )
  }

  if (kind === 'prop') {
    return (
      <div className="absolute inset-0 grid place-items-center">
        <div className="relative h-[24%] w-[64%] -rotate-[10deg]">
          <span className="absolute inset-y-0 left-0 w-[70%] rounded-full bg-foreground-faint" />
          <span className="absolute inset-y-[22%] right-0 w-[34%] rounded-full bg-surface-container-highest" />
        </div>
        <span className="absolute bottom-[20%] h-[4%] w-[46%] rounded-full bg-foreground-faint/40" />
      </div>
    )
  }

  return (
    <div className="absolute inset-0 flex items-end justify-center gap-[3%] pb-[14%]">
      {[38, 66, 46, 58, 30].map((height, index) => (
        <span
          className="w-[8%] rounded-t-sm bg-foreground-faint"
          key={index}
          style={{ height: `${height}%`, opacity: index % 2 ? 0.9 : 0.65 }}
        />
      ))}
    </div>
  )
}

function CharacterCard({ m }: { m: WebMessages }) {
  return (
    <div className={`col-span-3 mt-20 p-3 max-sm:col-span-5 max-sm:mt-0 ${cardClassName}`}>
      <div className="grid aspect-[4/5] place-items-center rounded-sm bg-muted">
        <div className="grid justify-items-center gap-2">
          <span className="size-12 rounded-full bg-surface-container-highest" />
          <span className="h-9 w-20 rounded-t-full bg-surface-container-high" />
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2 text-xs font-medium text-foreground">
        <ImageIcon aria-hidden="true" className="text-muted-foreground" size={14} />
        <span className="truncate">{m.home_preview_character_node()}</span>
      </div>
    </div>
  )
}

function VideoCard({ m }: { m: WebMessages }) {
  return (
    <div className={`col-span-4 p-3 max-sm:col-span-7 ${cardClassName}`}>
      <div className="relative grid aspect-video place-items-center overflow-hidden rounded-sm bg-foreground">
        <SceneGlyph />
        <span className="relative z-10 grid size-8 place-items-center rounded-full bg-background text-foreground">
          <Play aria-hidden="true" fill="currentColor" size={13} />
        </span>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 text-xs font-medium text-foreground">
        <span className="truncate">{m.home_preview_video_node()}</span>
        <span className="font-mono text-micro text-muted-foreground">00:08</span>
      </div>
    </div>
  )
}

function StoryboardStrip() {
  return (
    <div className={`col-span-10 col-start-2 mt-2 p-3 max-sm:col-span-12 max-sm:col-start-1 ${cardClassName}`}>
      <div className="grid grid-cols-4 gap-2">
        {Array.from({ length: 4 }).map((_, index) => (
          <div className="grid gap-2" key={index}>
            <div className="relative aspect-video overflow-hidden rounded-sm bg-muted">
              <span className="absolute bottom-0 left-0 h-1/2 w-full bg-surface-container-high" />
              <span className="absolute bottom-2 size-3 rounded-full bg-foreground-quaternary max-sm:size-2" style={{ left: `${24 + index * 14}%` }} />
            </div>
            <span className="font-mono text-micro tabular-nums text-muted-foreground">0{index + 1}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function AssistantPanel({ m }: { m: WebMessages }) {
  const steps = [m.home_preview_step_intent(), m.home_preview_step_assets(), m.home_preview_step_storyboard()]

  return (
    <aside className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] border-l border-border bg-background max-lg:hidden">
      <div className="flex h-12 items-center gap-2 border-b border-border px-4 text-sm font-medium text-foreground">
        <WandSparkles aria-hidden="true" className="text-muted-foreground" size={15} />
        {m.home_preview_chat_title()}
      </div>
      <div className="grid content-end gap-5 p-4">
        <div className="ml-8 rounded-md bg-muted px-3 py-2.5 text-caption leading-6 text-foreground-secondary">{m.home_preview_prompt()}</div>
        <ol className="m-0 grid list-none gap-3 border-l border-border p-0 pl-4">
          {steps.map((step) => (
            <li className="flex items-center gap-2 text-xs text-muted-foreground" key={step}>
              <Check aria-hidden="true" className="text-success" size={13} />
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <p className="m-0 text-caption leading-6 text-foreground-secondary">{m.home_preview_reply()}</p>
      </div>
    </aside>
  )
}

function ProductPreview({ m }: { m: WebMessages }) {
  return (
    <ShowcaseWindow
      bodyClassName="lg:grid-cols-[minmax(0,1fr)_20rem]"
      label={m.home_showcase_overview_alt()}
      title={m.home_preview_project()}
      trailing={m.home_preview_canvas()}
    >
      <div className={canvasClassName}>
        <CanvasTexture />
        <div className={canvasGridClassName}>
          <ScriptCard m={m} />
          <CharacterCard m={m} />
          <VideoCard m={m} />
          <StoryboardStrip />
        </div>
      </div>
      <AssistantPanel m={m} />
    </ShowcaseWindow>
  )
}

/**
 * Writing. Four stages down the left, the outline they produced in the middle,
 * and the selection panel floating over it — the one gesture that says the
 * draft can be revised in place rather than regenerated.
 */
function ScriptWorkbenchPreview({ m }: { m: WebMessages }) {
  const stages = [
    m.home_preview_script_step_synopsis(),
    m.home_preview_script_step_outline(),
    m.home_preview_script_step_beats(),
    m.home_preview_script_step_draft(),
  ]
  const checkpoints = [
    m.home_preview_script_checkpoint_goal(),
    m.home_preview_script_checkpoint_structure(),
    m.home_preview_script_checkpoint_density(),
    m.home_preview_script_checkpoint_matrix(),
  ]

  return (
    <ShowcaseWindow
      label={m.home_showcase_script_alt()}
      title={m.home_preview_series()}
      trailing={m.home_preview_workbench_script()}
    >
      <div className={canvasClassName}>
        <CanvasTexture />
        <div className={canvasGridClassName}>
          <div className="col-span-3 mt-6 grid gap-4 self-start max-sm:col-span-12 max-sm:mt-0">
            <div className={`p-5 ${cardClassName}`}>
              <ol className="relative m-0 grid list-none gap-4 p-0">
                <span aria-hidden="true" className="absolute bottom-2 left-[5px] top-2 w-px bg-border" />
                {stages.map((stage, index) => (
                  <li className="relative flex items-center gap-3 text-xs" key={stage}>
                    <span
                      aria-hidden="true"
                      className={`size-2.5 flex-none rounded-full ring-4 ring-background ${
                        index === 0 ? 'bg-success' : index === 1 ? 'bg-primary' : 'border border-border bg-background'
                      }`}
                    />
                    <span className={index === 1 ? 'font-medium text-foreground' : 'text-muted-foreground'}>{stage}</span>
                  </li>
                ))}
              </ol>
              <div className="mt-6 flex items-baseline gap-1.5 border-t border-border-subtle pt-4">
                <span className="font-mono text-2xl leading-none tabular-nums text-foreground">04</span>
                <span className="font-mono text-micro tabular-nums text-foreground-quaternary">/ 06</span>
                <span className="ml-auto text-micro text-muted-foreground">{m.home_preview_script_step_outline()}</span>
              </div>
            </div>

            {/* The stage that has not started: the plan is visible before the work is. */}
            <div className="rounded-md border border-dashed border-border p-4 max-sm:hidden">
              <span className="text-caption text-foreground-quaternary">{m.home_preview_script_step_beats()}</span>
              <div className="mt-4 opacity-50">
                <Bars widths={['82%', '58%', '70%']} />
              </div>
            </div>
          </div>

          <div className={`col-span-6 self-start p-4 max-sm:col-span-12 ${cardClassName}`}>
            <div className={cardTitleClassName}>
              <FileText aria-hidden="true" className="text-muted-foreground" size={15} />
              <span className="truncate">{m.home_preview_script_doc_outline()}</span>
              <span className="ml-auto font-mono text-micro tabular-nums text-success">+24</span>
              <span className="font-mono text-micro tabular-nums text-destructive">−0</span>
            </div>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {checkpoints.map((checkpoint, index) => (
                <span
                  className={
                    index === 3
                      ? 'inline-flex items-center gap-1.5 rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 text-micro font-medium text-primary'
                      : chipClassName
                  }
                  key={checkpoint}
                >
                  {index === 3 ? null : <Check aria-hidden="true" className="text-success" size={10} />}
                  {checkpoint}
                </span>
              ))}
            </div>
            <div className="mt-5 grid gap-2.5">
              <Bar className="bg-surface-container-highest" width="52%" />
              <Bars widths={['100%', '92%']} />
              <div className="grid gap-2.5 rounded-sm border-l-2 border-primary bg-primary/10 py-2 pl-3 pr-2">
                <Bar className="bg-primary/35" width="94%" />
                <Bar className="bg-primary/35" width="68%" />
              </div>
              <Bars widths={['96%', '88%', '100%', '82%', '58%']} />
            </div>
          </div>

          <div className={`col-span-3 mt-20 self-start p-4 max-sm:col-span-12 max-sm:mt-0 ${cardClassName}`}>
            <div className={cardTitleClassName}>
              <FileText aria-hidden="true" className="text-muted-foreground" size={15} />
              <span className="truncate">{m.home_preview_script_doc_bible()}</span>
            </div>
            <div className="mt-4 flex items-center gap-2 font-mono text-micro tabular-nums">
              <span className="text-success">+31</span>
              <span className="text-destructive">−2</span>
            </div>
            <div className="mt-4">
              <Bars widths={['100%', '76%', '88%', '94%', '62%']} />
            </div>
          </div>

          <div className={`relative z-10 col-span-5 col-start-4 -mt-14 self-start p-4 shadow-floating max-sm:col-span-12 max-sm:col-start-1 max-sm:mt-0 ${cardClassName}`}>
            <div className={cardTitleClassName}>
              <WandSparkles aria-hidden="true" className="text-muted-foreground" size={15} />
              <span>{m.home_preview_script_selection_title()}</span>
            </div>
            <p className="m-0 mt-3 text-xs leading-5 text-muted-foreground">{m.home_preview_script_selection_body()}</p>
            <div className="mt-4 flex items-center gap-2 rounded-md border border-border px-3 py-2">
              <Bar className="flex-1" width="auto" />
              <Send aria-hidden="true" className="flex-none text-muted-foreground" size={12} />
            </div>
          </div>

          <p className="col-span-3 col-start-10 m-0 mt-6 text-right font-mono text-micro tabular-nums text-foreground-quaternary max-sm:hidden">
            4936 · {m.home_preview_script_autosave()}
          </p>
        </div>
      </div>
    </ShowcaseWindow>
  )
}

/**
 * Style binding. The tonal ramp is the slide's one piece of colour, because
 * that is what this stage actually settles: everything generated later is
 * held to it.
 */
function StyleBindingPreview({ m }: { m: WebMessages }) {
  const tones = [
    { className: 'bg-foreground', key: 'ink', weight: 1.4 },
    { className: 'bg-foreground-secondary', key: 'graphite', weight: 1 },
    { className: 'bg-foreground-quaternary', key: 'ash', weight: 0.8 },
    { className: 'bg-primary/70', key: 'accent', weight: 0.35 },
    { className: 'bg-surface-container-highest', key: 'fog', weight: 0.9 },
    { className: 'bg-surface-container-high', key: 'paper', weight: 1.2 },
  ]
  const prompts = [
    { key: 'image', span: 'col-span-4 col-start-7 mt-16', title: m.home_preview_style_image_prompt() },
    { key: 'video', span: 'col-span-5 col-start-2 mt-2', title: m.home_preview_style_video_prompt() },
  ]

  return (
    <ShowcaseWindow
      label={m.home_showcase_style_alt()}
      title={m.home_preview_series()}
      trailing={m.home_preview_stage_style()}
    >
      <div className={canvasClassName}>
        <CanvasTexture />
        <div className={canvasGridClassName}>
          <div className={`col-span-5 mt-2 self-start overflow-hidden max-sm:col-span-12 max-sm:mt-0 ${cardClassName}`}>
            <div className={`px-5 pt-5 ${cardTitleClassName}`}>
              <Palette aria-hidden="true" className="text-muted-foreground" size={15} />
              <span>{m.home_preview_style_panel()}</span>
            </div>
            <div className="mt-5 flex h-16">
              {tones.map((tone) => (
                <span className={tone.className} key={tone.key} style={{ flex: tone.weight }} />
              ))}
            </div>
            <p className="m-0 mt-5 px-5 text-micro font-medium tracking-wide text-foreground-secondary">{m.home_preview_style_summary()}</p>
            <div className="mt-3 px-5 pb-5">
              <Bars widths={['100%', '94%', '62%']} />
            </div>
          </div>

          {prompts.map((prompt) => (
            <div className={`${prompt.span} self-start p-4 max-sm:col-span-12 max-sm:col-start-1 max-sm:mt-0 ${cardClassName}`} key={prompt.key}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-caption font-medium text-foreground">{prompt.title}</span>
                <Copy aria-hidden="true" className="text-foreground-quaternary" size={13} />
              </div>
              <div className="mt-4 grid gap-2.5 rounded-sm bg-muted py-3 pr-3">
                {['92%', '84%', '46%'].map((width, index) => (
                  <div className="flex items-center gap-3" key={width}>
                    <span className="w-8 flex-none border-r border-border-subtle pr-2 text-right font-mono text-micro tabular-nums text-foreground-faint">
                      {index + 1}
                    </span>
                    <Bar width={width} />
                  </div>
                ))}
              </div>
            </div>
          ))}

          <div className={`col-span-4 col-start-8 mt-10 self-start p-4 max-sm:col-span-12 max-sm:col-start-1 max-sm:mt-0 ${cardClassName}`}>
            <span className="text-caption font-medium text-foreground">{m.home_preview_style_image_negative()}</span>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {['3.5rem', '4.5rem', '3rem', '5rem', '3.75rem', '4rem'].map((width) => (
                <span className="h-5 rounded-full bg-muted" key={width} style={{ width }} />
              ))}
            </div>
          </div>

          <p className="col-span-7 col-start-2 m-0 mt-5 text-xs leading-5 text-foreground-quaternary max-sm:col-span-12 max-sm:col-start-1">
            {m.home_preview_style_note()}
          </p>
        </div>
      </div>
    </ShowcaseWindow>
  )
}

/**
 * Episode planning. A season reads as pictures and pace, so each episode is a
 * poster in cinemascope with its four stages under it, and the header carries
 * the whole ten-episode run as one bar chart — the two things a producer
 * actually looks for: what is shot, and how far along everything else is.
 */
function EpisodePlanPreview({ m }: { m: WebMessages }) {
  const season = [4, 3, 3, 2, 2, 2, 1, 1, 1, 0]
  const episodes = [
    { done: 3, offset: 'mt-0', scene: 0, stage: m.home_preview_stage_video() },
    { done: 2, offset: 'mt-5', scene: 1, stage: m.home_preview_stage_storyboard() },
    { done: 2, offset: 'mt-3', scene: 2, stage: m.home_preview_stage_storyboard() },
    { done: 1, offset: 'mt-5', scene: 3, stage: m.home_preview_stage_assets() },
    { done: 1, offset: 'mt-0', scene: null, stage: m.home_preview_stage_assets() },
    { done: 0, offset: 'mt-4', scene: null, stage: m.home_preview_stage_script() },
  ]

  return (
    <ShowcaseWindow
      label={m.home_showcase_episodes_alt()}
      title={m.home_preview_series()}
      trailing={m.home_preview_stage_episodes()}
    >
      <div className={canvasClassName}>
        <CanvasTexture fade />
        <div className="mb-4 flex items-center gap-4">
          <span className="text-caption font-medium text-foreground">{m.home_preview_episodes_list()}</span>
          <span className="text-micro tabular-nums text-muted-foreground">{m.home_preview_episodes_count()}</span>
          <span aria-hidden="true" className="flex items-end gap-1">
            {season.map((done, index) => (
              <span className="relative h-5 w-1.5 overflow-hidden rounded-full bg-surface-container-high" key={index}>
                <span
                  className={`absolute inset-x-0 bottom-0 rounded-full ${done === 4 ? 'bg-success' : 'bg-foreground-quaternary'}`}
                  style={{ height: `${done * 25}%` }}
                />
              </span>
            ))}
          </span>
          <span aria-hidden="true" className="h-px flex-1 bg-border" />
        </div>

        <div className={canvasGridClassName}>
          {episodes.map((episode, index) => (
            <div className={`col-span-4 ${episode.offset} self-start overflow-hidden max-sm:col-span-12 max-sm:mt-0 ${cardClassName}`} key={index}>
              {episode.scene === null ? (
                <div className="grid aspect-[21/9] place-items-center bg-muted p-2">
                  <span className="grid size-full place-items-center rounded-sm border border-dashed border-border text-micro text-foreground-quaternary">
                    {m.home_preview_episodes_pending()}
                  </span>
                </div>
              ) : (
                <div className="relative aspect-[21/9] overflow-hidden bg-foreground">
                  <SceneGlyph variant={episode.scene} />
                </div>
              )}
              <div className="border-t border-border-subtle p-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-mono text-lg leading-none tabular-nums text-foreground-faint">{String(index + 1).padStart(2, '0')}</span>
                  <span className="truncate text-micro tracking-wide text-muted-foreground">{episode.stage}</span>
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <span aria-hidden="true" className="flex flex-1 items-center gap-1">
                    {Array.from({ length: 4 }).map((_, stage) => (
                      <span
                        className={`h-1.5 flex-1 rounded-full ${
                          stage < episode.done ? 'bg-success' : stage === episode.done ? 'bg-primary' : 'bg-surface-container-high'
                        }`}
                        key={stage}
                      />
                    ))}
                  </span>
                  <span className="flex-none font-mono text-micro tabular-nums text-foreground-quaternary">{m.home_preview_episodes_duration()}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </ShowcaseWindow>
  )
}

/**
 * Asset workspace. Sheets pinned to a canvas, each captioned with what it is
 * and how many looks it holds; the location is a rendered frame, so the wall
 * has one dark note in it. The inspector floats in over the nodes, because in
 * the product it is a panel you open on one asset, not a page you go to.
 */
function AssetWorkspacePreview({ m }: { m: WebMessages }) {
  const assets: {
    caption: string
    count: string
    kind: 'character' | 'location' | 'prop'
    offset: string
    ratio: string
    span: string
    variant: number
  }[] = [
    { caption: m.home_preview_assets_kind(), count: '3', kind: 'character', offset: 'mt-0', ratio: '21 / 9', span: 'col-span-5', variant: 0 },
    { caption: m.home_preview_assets_kind(), count: '2', kind: 'character', offset: 'mt-6', ratio: '16 / 9', span: 'col-span-4', variant: 1 },
    { caption: m.home_preview_assets_prop(), count: '1', kind: 'prop', offset: 'mt-1', ratio: '16 / 9', span: 'col-span-3', variant: 0 },
    { caption: m.home_preview_assets_location(), count: '2', kind: 'location', offset: 'mt-3', ratio: '16 / 9', span: 'col-span-3', variant: 0 },
  ]

  return (
    <ShowcaseWindow
      label={m.home_showcase_assets_alt()}
      title={m.home_preview_project()}
      trailing={m.home_preview_stage_assets()}
    >
      <div className={canvasClassName}>
        <CanvasTexture fade />
        <FlowLines />
        <div className="mb-4 flex items-center gap-3">
          <span className={chipClassName}>
            <Layers aria-hidden="true" size={11} />
            {m.home_preview_assets_group()}
          </span>
          <span aria-hidden="true" className="h-px flex-1 bg-border" />
        </div>

        <div className={canvasGridClassName}>
          {assets.map((asset, index) => (
            <div className={`relative ${asset.span} ${asset.offset} self-start p-2 max-sm:col-span-6 max-sm:mt-0 ${cardClassName}`} key={index}>
              <span aria-hidden="true" className="absolute -left-1 top-1/2 size-2 -translate-y-1/2 rounded-full border border-border bg-background" />
              <span aria-hidden="true" className="absolute -right-1 top-1/2 size-2 -translate-y-1/2 rounded-full border border-border bg-background" />
              <div
                className="relative overflow-hidden rounded-sm bg-gradient-to-b from-muted to-surface-container-high/40"
                style={{ aspectRatio: asset.ratio }}
              >
                <AssetGlyph kind={asset.kind} variant={asset.variant} />
              </div>
              <div className="flex items-center gap-2 px-1 pb-0.5 pt-2.5">
                <span className="truncate text-micro text-muted-foreground">{asset.caption}</span>
                <span className="ml-auto font-mono text-micro tabular-nums text-foreground-quaternary">{asset.count}</span>
              </div>
            </div>
          ))}

          {/* The one rendered frame on the wall: a location, already shot. */}
          <div className={`relative col-span-4 mt-0 self-start p-2 max-sm:col-span-6 max-sm:mt-0 ${cardClassName}`}>
            <span aria-hidden="true" className="absolute -left-1 top-1/2 size-2 -translate-y-1/2 rounded-full border border-border bg-background" />
            <div className="relative aspect-video overflow-hidden rounded-sm bg-foreground">
              <SceneGlyph variant={2} />
            </div>
            <div className="flex items-center gap-2 px-1 pb-0.5 pt-2.5">
              <span className="truncate text-micro text-muted-foreground">{m.home_preview_assets_location()}</span>
              <span className="ml-auto font-mono text-micro tabular-nums text-foreground-quaternary">1</span>
            </div>
          </div>

          <div className={`relative z-10 col-span-5 -mt-6 self-start p-4 shadow-floating max-sm:col-span-12 max-sm:mt-0 ${cardClassName}`}>
            <div className="flex items-center gap-2">
              <span className="text-caption font-medium text-foreground">{m.home_preview_assets_subject()}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-micro text-muted-foreground">{m.home_preview_assets_kind()}</span>
              <span className="ml-auto flex items-center gap-1.5 text-micro text-muted-foreground">
                <Check aria-hidden="true" className="text-success" size={11} />
                {m.home_preview_assets_state()}
              </span>
            </div>
            <div className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] gap-4">
              <div className="grid content-start gap-2.5">
                <Bars widths={['100%', '88%', '54%']} />
                <span className={`${chipClassName} mt-1 w-fit`}>
                  <Check aria-hidden="true" className="text-success" size={11} />
                  {m.home_preview_assets_look()}
                </span>
              </div>
              <div className="flex gap-2">
                {[0, 1, 2].map((variant) => (
                  <div
                    className={`relative w-12 overflow-hidden rounded-sm bg-gradient-to-b from-muted to-surface-container-high/40 ${
                      variant === 0 ? 'ring-1 ring-primary' : ''
                    }`}
                    key={variant}
                    style={{ aspectRatio: '3 / 4' }}
                  >
                    <AssetGlyph kind="character" variant={2} />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </ShowcaseWindow>
  )
}

/**
 * Shot video. Three shots have landed and five are still holding their frame;
 * the panel beside them is the compiled plan those frames came from, which is
 * what makes the half-finished canvas legible rather than broken.
 */
function ShotVideoPreview({ m }: { m: WebMessages }) {
  const shots = [
    { offset: 'mt-0', rendered: true, span: 'col-span-7' },
    { offset: 'mt-8', rendered: true, span: 'col-span-5' },
    { offset: 'mt-2', rendered: true, span: 'col-span-5' },
    { offset: 'mt-6', rendered: false, span: 'col-span-4' },
    { offset: 'mt-0', rendered: false, span: 'col-span-3' },
  ]

  return (
    <ShowcaseWindow
      bodyClassName="lg:grid-cols-[minmax(0,1fr)_20rem]"
      label={m.home_showcase_video_alt()}
      title={m.home_preview_project()}
      trailing={m.home_preview_stage_video()}
    >
      <div className={canvasClassName}>
        <CanvasTexture fade />
        <div className="mb-4 flex items-center gap-3">
          <span className="text-caption font-medium text-foreground">{m.home_preview_video_progress()}</span>
          <span aria-hidden="true" className="h-px flex-1 bg-border" />
        </div>
        <div className={canvasGridClassName}>
          {shots.map((shot, index) => (
            <div className={`${shot.span} ${shot.offset} self-start p-2 max-sm:col-span-6 max-sm:mt-0 ${cardClassName}`} key={index}>
              {shot.rendered ? (
                <div className="relative grid aspect-video place-items-center overflow-hidden rounded-sm bg-foreground">
                  <SceneGlyph />
                  <span className="relative z-10 grid size-8 place-items-center rounded-full bg-background text-foreground">
                    <Play aria-hidden="true" fill="currentColor" size={12} />
                  </span>
                  <span className="absolute bottom-2 right-2 rounded-sm bg-foreground/70 px-1.5 py-0.5 font-mono text-micro tabular-nums text-background">
                    00:12
                  </span>
                </div>
              ) : (
                <div className="grid aspect-video place-items-center rounded-sm border border-dashed border-border bg-muted text-micro text-foreground-quaternary">
                  {m.home_preview_video_pending()}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <aside className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] border-l border-border bg-background max-lg:hidden">
        <div className="flex h-12 items-center gap-2 border-b border-border px-4 text-sm font-medium text-foreground">
          <Film aria-hidden="true" className="text-muted-foreground" size={15} />
          {m.home_preview_stage_video()}
        </div>
        <div className="grid content-start gap-4 p-4">
          <div className="ml-8 rounded-md bg-muted px-3 py-2.5 text-caption leading-6 text-foreground-secondary">{m.home_preview_video_request()}</div>
          <p className="m-0 truncate font-mono text-micro text-foreground-quaternary">production.storyboard_to_video</p>
          <div className="flex items-center gap-2 text-xs font-medium text-foreground">
            <Check aria-hidden="true" className="text-success" size={13} />
            {m.home_preview_video_plan()}
          </div>
          <ol className="m-0 grid list-none gap-0 p-0">
            {Array.from({ length: 6 }).map((_, index) => (
              <li className="flex items-center gap-2 border-t border-border-subtle py-2.5 text-xs text-muted-foreground" key={index}>
                <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-foreground-faint" />
                <span className="truncate">
                  {m.home_preview_video_shot()} {index + 1}
                </span>
                <span className="ml-auto flex-none font-mono text-micro tabular-nums text-foreground-quaternary">{m.home_preview_video_shot_meta()}</span>
              </li>
            ))}
          </ol>
        </div>
      </aside>
    </ShowcaseWindow>
  )
}

interface HomeShowcaseSlide {
  alt: string
  body: string
  key: string
  preview: ReactNode
  title: string
}

export function ProductShowcase({ m }: { m: WebMessages }) {
  const firstSlideRef = useRef<HTMLLIElement>(null)
  const railRef = useRef<HTMLOListElement>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [frameHeight, setFrameHeight] = useState<number>()
  const slides: HomeShowcaseSlide[] = [
    {
      alt: m.home_showcase_overview_alt(),
      body: m.home_showcase_overview_body(),
      key: 'overview',
      preview: <ProductPreview m={m} />,
      title: m.home_showcase_overview_title(),
    },
    {
      alt: m.home_showcase_script_alt(),
      body: m.home_showcase_script_body(),
      key: 'script',
      preview: <ScriptWorkbenchPreview m={m} />,
      title: m.home_showcase_script_title(),
    },
    {
      alt: m.home_showcase_style_alt(),
      body: m.home_showcase_style_body(),
      key: 'style',
      preview: <StyleBindingPreview m={m} />,
      title: m.home_showcase_style_title(),
    },
    {
      alt: m.home_showcase_episodes_alt(),
      body: m.home_showcase_episodes_body(),
      key: 'episodes',
      preview: <EpisodePlanPreview m={m} />,
      title: m.home_showcase_episodes_title(),
    },
    {
      alt: m.home_showcase_assets_alt(),
      body: m.home_showcase_assets_body(),
      key: 'assets',
      preview: <AssetWorkspacePreview m={m} />,
      title: m.home_showcase_assets_title(),
    },
    {
      alt: m.home_showcase_video_alt(),
      body: m.home_showcase_video_body(),
      key: 'video',
      preview: <ShotVideoPreview m={m} />,
      title: m.home_showcase_video_title(),
    },
  ]
  const activeSlide = slides[activeIndex] ?? slides[0]!

  useEffect(() => {
    const firstSlide = firstSlideRef.current
    if (!firstSlide) return

    const syncFrameHeight = () => setFrameHeight(firstSlide.offsetHeight)
    syncFrameHeight()
    const observer = new ResizeObserver(syncFrameHeight)
    observer.observe(firstSlide)
    return () => observer.disconnect()
  }, [])

  const goToSlide = (index: number) => {
    const nextIndex = Math.max(0, Math.min(slides.length - 1, index))
    const rail = railRef.current
    const slide = rail?.children.item(nextIndex) as HTMLElement | null
    if (rail && slide) rail.scrollTo({ left: slide.offsetLeft })
    setActiveIndex(nextIndex)
  }

  const updateActiveSlide = () => {
    const rail = railRef.current
    if (!rail) return
    const railCenter = rail.scrollLeft + rail.clientWidth / 2
    let nearestIndex = 0
    let nearestDistance = Number.POSITIVE_INFINITY
    Array.from(rail.children).forEach((slide, index) => {
      const element = slide as HTMLElement
      const distance = Math.abs(element.offsetLeft + element.clientWidth / 2 - railCenter)
      if (distance < nearestDistance) {
        nearestDistance = distance
        nearestIndex = index
      }
    })
    setActiveIndex(nearestIndex)
  }

  return (
    <section aria-label={m.home_showcase_label()} className="mx-auto mt-16 max-w-6xl">
      <ol
        className="m-0 flex snap-x snap-mandatory list-none items-start gap-4 overflow-x-auto overflow-y-hidden p-0 scroll-smooth motion-reduce:scroll-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onScroll={updateActiveSlide}
        ref={railRef}
        style={frameHeight ? { height: frameHeight } : undefined}
      >
        {slides.map((slide, index) => (
          <li
            className="w-full min-w-0 flex-none snap-center self-start"
            data-showcase-slide={slide.key}
            key={slide.key}
            ref={index === 0 ? firstSlideRef : undefined}
            style={index > 0 && frameHeight ? { height: frameHeight } : undefined}
          >
            {slide.preview}
          </li>
        ))}
      </ol>

      <div className="mt-5 grid items-end gap-5 text-left sm:grid-cols-[minmax(0,1fr)_auto]">
        <div aria-live="polite">
          <p className="m-0 font-mono text-micro tabular-nums text-foreground-quaternary">
            {String(activeIndex + 1).padStart(2, '0')} / {String(slides.length).padStart(2, '0')}
          </p>
          <h2 className="m-0 mt-2 text-base font-semibold text-foreground">{activeSlide.title}</h2>
          <p className="m-0 mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">{activeSlide.body}</p>
        </div>

        <div className="flex items-center justify-between gap-4 sm:justify-end">
          <div aria-label={m.home_showcase_pagination()} className="flex items-center gap-2" role="group">
            {slides.map((slide, index) => (
              <button
                aria-current={index === activeIndex ? 'true' : undefined}
                aria-label={`${index + 1}. ${slide.title}`}
                className="size-2 rounded-full bg-border transition-[width,background-color] aria-current:w-6 aria-current:bg-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
                key={slide.key}
                onClick={() => goToSlide(index)}
                type="button"
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            <button
              aria-label={m.home_showcase_previous()}
              className="grid size-9 place-items-center rounded-full border border-border text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-35"
              disabled={activeIndex === 0}
              onClick={() => goToSlide(activeIndex - 1)}
              type="button"
            >
              <ChevronLeft aria-hidden="true" size={16} />
            </button>
            <button
              aria-label={m.home_showcase_next()}
              className="grid size-9 place-items-center rounded-full border border-border text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-35"
              disabled={activeIndex === slides.length - 1}
              onClick={() => goToSlide(activeIndex + 1)}
              type="button"
            >
              <ChevronRight aria-hidden="true" size={16} />
            </button>
          </div>
        </div>
      </div>
      <p className="m-0 mt-3 text-left text-xs text-foreground-quaternary">{m.home_showcase_hint()}</p>
    </section>
  )
}

/**
 * The pipeline as it is actually shaped: three things a project settles
 * once, then three a producer repeats for every episode.
 *
 * A single row of 01/02/03 said less than it looked like it did — it
 * put style after the breakdown, which is neither how the product works
 * nor what the page's own copy claims two sections later. Splitting the
 * two tracks is also what explains the two screens a user meets: the
 * studio, and an episode inside it.
 */
function WorkflowSection({ m }: { m: WebMessages }) {
  const tracks = [
    {
      label: m.home_track_project(),
      steps: [
        { body: m.home_step_script_body(), title: m.home_step_script_title() },
        { body: m.home_step_style_body(), title: m.home_step_style_title() },
        { body: m.home_step_breakdown_body(), title: m.home_step_breakdown_title() },
      ],
    },
    {
      label: m.home_track_episode(),
      steps: [
        { body: m.home_step_assets_body(), title: m.home_step_assets_title() },
        { body: m.home_step_storyboard_body(), title: m.home_step_storyboard_title() },
        { body: m.home_step_video_body(), title: m.home_step_video_title() },
      ],
    },
  ]

  return (
    <section className="border-t border-border-subtle py-24 max-md:py-16" id="workflow">
      <div className={pageWidthClassName}>
        <div className="grid gap-8 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-20">
          <div>
            <p className="m-0 text-xs font-medium tracking-wide text-muted-foreground">{m.home_workflow_kicker()}</p>
            <h2 className="m-0 mt-4 max-w-xl text-4xl leading-tight font-semibold tracking-tight text-foreground max-md:text-3xl">{m.home_workflow_title()}</h2>
          </div>
          <p className="m-0 self-end text-base leading-7 text-muted-foreground">{m.home_workflow_body()}</p>
        </div>

        <div className="mt-16 grid gap-12">
          {tracks.map((track, trackIndex) => (
            <div key={track.label}>
              <div className="flex items-center gap-3">
                <span className="text-xs font-medium tracking-wide text-foreground-secondary">{track.label}</span>
                <span aria-hidden="true" className="h-px flex-1 bg-border-subtle" />
              </div>
              <ol className="m-0 mt-6 grid list-none gap-x-6 gap-y-8 p-0 md:grid-cols-3">
                {track.steps.map((step, index) => (
                  <li className="relative border-t border-border pt-5" key={step.title}>
                    <span className="font-mono text-micro tabular-nums text-foreground-quaternary">
                      {trackIndex + 1}.{index + 1}
                    </span>
                    {/* The rule carries the arrow: the step order is the
                        claim this section is making, so it is drawn. */}
                    {index < track.steps.length - 1 ? (
                      <ArrowRight
                        aria-hidden="true"
                        className="absolute -top-2 right-[-1.15rem] size-3.5 text-foreground-quaternary max-md:hidden"
                        strokeWidth={1.75}
                      />
                    ) : null}
                    <h3 className="m-0 mt-4 text-base font-semibold text-foreground">{step.title}</h3>
                    <p className="m-0 mt-2 text-sm leading-6 text-muted-foreground">{step.body}</p>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

function PrinciplesSection({ m }: { m: WebMessages }) {
  const principles = [
    {
      body: m.home_principle_context_body(),
      title: m.home_principle_context_title(),
    },
    {
      body: m.home_principle_editable_body(),
      title: m.home_principle_editable_title(),
    },
    {
      body: m.home_principle_trace_body(),
      title: m.home_principle_trace_title(),
    },
  ]

  return (
    <section className="bg-sidebar py-24 max-md:py-16" id="principles">
      <div className={pageWidthClassName}>
        <p className="m-0 text-xs font-medium tracking-wide text-muted-foreground">{m.home_principles_kicker()}</p>
        <h2 className="m-0 mt-4 max-w-3xl text-4xl leading-tight font-semibold tracking-tight text-foreground max-md:text-3xl">{m.home_principles_title()}</h2>
        <div className="mt-14 grid gap-8 md:grid-cols-3">
          {principles.map((principle) => (
            <article className="border-t border-border pt-5" key={principle.title}>
              <h3 className="m-0 text-base font-semibold text-foreground">{principle.title}</h3>
              <p className="m-0 mt-2 text-sm leading-6 text-muted-foreground">{principle.body}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}

export function HomePage() {
  const m = useMessages()
  const { isAuthenticated } = useAuth()

  return (
    <main className="h-full min-h-dvh overflow-y-auto bg-background text-foreground">
      <HomeHeader m={m} />

      <section className="pb-24 pt-20 text-center max-md:pb-16 max-md:pt-12">
        <div className={pageWidthClassName}>
          <div className="mx-auto flex max-w-md items-center gap-4">
            <span aria-hidden="true" className="h-px flex-1 bg-border" />
            <p className="m-0 text-micro font-medium tracking-[0.14em] text-muted-foreground">{m.home_hero_kicker()}</p>
            <span aria-hidden="true" className="h-px flex-1 bg-border" />
          </div>
          <h1 className="m-0 mt-7 text-7xl leading-[1.04] font-medium tracking-[-0.045em] text-foreground max-xl:text-6xl max-lg:text-5xl max-md:text-4xl">
            <span className="block">{m.home_hero_title_primary()}</span>
            <span className="block">{m.home_hero_title_secondary()}</span>
          </h1>
          <p className="mx-auto mb-0 mt-6 max-w-2xl text-base leading-7 text-muted-foreground">{m.home_hero_body()}</p>
          <div className="mt-8 flex items-center justify-center">
            <Link className={primaryLinkClassName} to={isAuthenticated ? '/projects' : '/login'}>
              {m.home_start_creating()}
              <ArrowRight aria-hidden="true" size={15} />
            </Link>
          </div>
          <ProductShowcase m={m} />
        </div>
      </section>

      <WorkflowSection m={m} />
      <PrinciplesSection m={m} />

      <footer className="border-t border-border-subtle py-6">
        <div className={`${pageWidthClassName} text-center`}>
          <p className="m-0 text-xs leading-5 text-muted-foreground">{m.home_footer_product()}</p>
        </div>
      </footer>
    </main>
  )
}
