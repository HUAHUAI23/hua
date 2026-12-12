import { expect, test } from 'bun:test'

import {
  actionButtonClassName,
  activeChipClassName,
  backButtonClassName,
  chipClassName,
  contentClassName,
  filterPanelClassName,
  gridClassName,
  iconButtonClassName,
  pageClassName,
  searchClearButtonClassName,
  searchClassName,
  searchInputClassName,
  searchTokenClassName,
  segmentItemClassName,
  segmentedGroupClassName,
  thumbnailClassName,
  toolbarActionsClassName,
  toolbarClassName,
  toolbarRowClassName,
  uploadCardClassName,
} from './asset-library-styles'

test('asset library layout uses a compact sticky toolbar instead of a title header', () => {
  expect(pageClassName).not.toContain('grid-rows-[auto_minmax(0,1fr)]')
  expect(contentClassName).not.toContain('px-6')
  expect(toolbarClassName).toContain('sticky top-0')
  expect(toolbarClassName).toContain('border-b border-border')
  expect(toolbarClassName).toContain('px-6 py-3')
  expect(toolbarClassName).not.toContain('backdrop-blur')
  expect(gridClassName).toContain('px-6 py-6')
  expect(gridClassName).toContain('repeat(auto-fill,minmax(14.5rem,16.5rem))')
})

test('asset library toolbar is a single search row with one primary upload action', () => {
  expect(searchClassName).toContain('bg-muted')
  expect(searchClassName).toContain('focus-within:bg-background')
  // Standing alone under the grid, load-more keeps a boundary of its own.
  expect(actionButtonClassName).toContain('border border-border')
  expect(actionButtonClassName).toContain('bg-background')
})

test('asset library toolbar keeps one 32px baseline: capped field, actions pinned right', () => {
  // The field grows with the viewport but stops at a readable measure instead of
  // stretching the full page width.
  expect(searchClassName).toContain('flex-1')
  expect(searchClassName).toContain('max-w-[26rem]')
  expect(toolbarRowClassName).toContain('items-center')
  expect(toolbarActionsClassName).toContain('sm:ml-auto')
  expect(toolbarActionsClassName).toContain('flex-none')
  for (const className of [searchClassName, actionButtonClassName, backButtonClassName]) {
    expect(className).toContain('h-8')
  }
  // Every toolbar control answers the keyboard, not just the pointer.
  for (const className of [actionButtonClassName, backButtonClassName]) {
    expect(className).toContain('focus-visible:ring-2')
  }
})

test('asset library uses a faceted search field: filters live in-field as tokens, opened from a popover', () => {
  expect(searchClassName).toContain('h-8')
  expect(searchClassName).toContain('group/search')
  expect(searchClassName).toContain('cursor-text')
  expect(searchInputClassName).toContain('[&::-webkit-search-cancel-button]:hidden')
  expect(searchClearButtonClassName).toContain('size-6')
  // selected filters are brand-tinted removable tokens inside the search box
  expect(searchTokenClassName).toContain('bg-muted')
  expect(searchTokenClassName).toContain('text-foreground')
  // the filter popover lines up under the field it filters
  expect(filterPanelClassName).toContain('w-[var(--radix-popover-trigger-width)]')
  expect(filterPanelClassName).toContain('min-w-[19rem]')
  expect(filterPanelClassName).toContain('overflow-y-auto')
})

// apps/web does not carry @types/node or @types/bun; the runtime is Bun in every case.
declare const Bun: { file(path: URL): { text(): Promise<string> } }

test('toolbar actions come from the shared Button: a quiet secondary beside one ink primary', async () => {
  const source = await Bun.file(new URL('./asset-library-page.tsx', import.meta.url)).text()
  // Two bordered boxes on a near-empty toolbar read as two competing primaries,
  // and a hand-rolled string drifts from the button every other board uses.
  expect(source).toContain("import { Button } from '@mina/ui/components/button'")
  expect(source).toContain('variant="ghost"')
  expect(source).not.toContain('primaryActionButtonClassName')
})

test('filter panel controls live in one overlay layer, never a popper inside the popover', async () => {
  const source = await Bun.file(new URL('./asset-library-filters.tsx', import.meta.url)).text()
  // A Radix Select mounted inside the open Popover fights it for focus and outside-click,
  // and its dropdown escapes the panel. Chips and segmented rows stay in the same layer.
  expect(source).not.toContain('@mina/ui/components/select')
  expect(source).not.toContain('data-radix-popper-content-wrapper')
})

test('filter chips read as controls at rest and take the ink treatment when checked', () => {
  expect(chipClassName).toContain('bg-muted')
  expect(chipClassName).toContain('hover:bg-accent')
  expect(chipClassName).toContain('focus-visible:ring-2')
  // A checked chip must differ from the hover value, not just tint it.
  expect(activeChipClassName).toContain('bg-foreground')
  expect(activeChipClassName).toContain('text-background')
  expect(activeChipClassName).not.toContain('bg-accent')
})

test('asset library controls follow a 6/6/4 concentric corner-radius cascade', () => {
  // h-8 primary tier shares the base radius (6px)
  expect(searchClassName).toContain('rounded-md')
  expect(actionButtonClassName).toContain('rounded-md')
  // h-7 secondary tier (6px)
  expect(chipClassName).toContain('rounded-md')
  expect(segmentedGroupClassName).toContain('rounded-md')
  // h-6 inner segment is concentric with the 6px group minus its 2px padding (4px)
  expect(segmentItemClassName).toContain('rounded-sm')
  expect(segmentItemClassName).not.toContain('rounded-[')
})

test('asset library kind and source rows use segmented controls on a recessed track', () => {
  expect(segmentedGroupClassName).toContain('rounded-md')
  expect(segmentedGroupClassName).toContain('bg-muted')
  expect(segmentItemClassName).toContain('text-foreground-secondary')
  // active state is driven by Radix ToggleGroup's data-[state=on], not a manual class
  expect(segmentItemClassName).toContain('data-[state=on]:bg-raised')
  expect(segmentItemClassName).toContain('data-[state=on]:text-foreground')
})

test('asset library cards use stable media ratios and quiet hover affordances', () => {
  expect(thumbnailClassName).toContain('aspect-[4/3]')
  expect(uploadCardClassName).toContain('border border-dashed')
  expect(uploadCardClassName).toContain('bg-muted/50')
  expect(iconButtonClassName).toContain('rounded-md')
  expect(iconButtonClassName).toContain('group-hover:opacity-100')
})
