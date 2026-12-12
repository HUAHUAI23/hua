export const pageClassName = 'grid h-full min-h-0 min-w-0 overflow-hidden bg-background'
// Standing alone under the grid, "load more" needs a boundary to read as a
// control. The toolbar pair comes from the shared Button instead.
export const actionButtonClassName = 'inline-flex h-8 flex-none items-center gap-1.5 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground shadow-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none'
export const backButtonClassName = 'inline-flex h-8 max-w-52 flex-none items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-sm font-medium text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none'
export const contentClassName = 'min-h-0 min-w-0 overflow-y-auto [scrollbar-gutter:stable]'
export const toolbarClassName = 'sticky top-0 z-10 grid gap-2 border-b border-border bg-background px-6 py-3 max-md:px-4'
export const toolbarRowClassName = 'flex min-w-0 flex-wrap items-center gap-2'
export const toolbarActionsClassName = 'flex flex-none items-center gap-2 max-sm:ml-0 sm:ml-auto'
export const searchClassName = 'group/search flex h-8 w-full min-w-0 max-w-[26rem] flex-1 cursor-text items-center gap-2 rounded-md border border-transparent bg-muted pr-1 pl-2.5 text-muted-foreground transition-colors hover:bg-accent focus-within:border-input focus-within:bg-background focus-within:ring-2 focus-within:ring-(--ring-soft)'
export const searchInputClassName = 'min-w-0 flex-1 border-0 bg-transparent text-sm font-medium text-foreground outline-0 placeholder:font-normal placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden'
export const searchClearButtonClassName = 'inline-flex size-6 flex-none items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground-secondary focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none'
export const chipClassName = 'inline-flex h-7 items-center gap-1.5 rounded-md bg-muted px-2.5 text-xs font-medium text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none'
export const segmentedGroupClassName = 'flex h-7 w-full items-center gap-0.5 rounded-md bg-muted p-0.5'
// Overrides shadcn's toggleVariants to keep the recessed-track + raised-active look
// while ToggleGroup (Radix) supplies roving focus, arrow-key nav and radiogroup semantics.
// flex-1 makes the segments split the panel width equally so the kind and source rows line up.
export const segmentItemClassName = 'h-6 min-w-0 flex-1 gap-1.5 rounded-sm px-2 text-xs font-medium text-foreground-secondary hover:bg-transparent hover:text-foreground data-[state=on]:bg-raised data-[state=on]:text-foreground data-[state=on]:shadow-sm'
export const activeChipClassName = 'bg-foreground text-background hover:bg-foreground/90 hover:text-background'
// Faceted-search field: selected filters live inside the search box as removable tokens.
export const searchTokenClassName = 'inline-flex h-6 flex-none items-center gap-0.5 rounded-sm border border-border bg-muted py-0 pr-0.5 pl-2 text-xs font-medium text-foreground'
export const searchTokenRemoveClassName = 'inline-flex size-4 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
// Filter popover anchored to the search field.
export const filterPanelClassName = 'max-h-[26rem] w-[var(--radix-popover-trigger-width)] min-w-[19rem] gap-3 overflow-y-auto'
export const filterSectionClassName = 'flex flex-col gap-1.5'
export const filterSectionLabelClassName = 'text-micro font-medium text-muted-foreground'
export const filterChipsRowClassName = 'flex flex-wrap items-center gap-1'
export const filterScrollRowClassName = 'flex max-h-[4.75rem] flex-wrap items-center gap-1 overflow-y-auto'
export const filterClearButtonClassName = 'inline-flex h-7 items-center gap-1 self-start rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground-secondary'
export const gridClassName = 'grid min-w-0 justify-start gap-x-6 gap-y-7 px-6 py-6 [grid-template-columns:repeat(auto-fill,minmax(14.5rem,16.5rem))] max-md:px-4 max-sm:grid-cols-1'
export const cardClassName = 'group relative w-full min-w-0 rounded-md border border-transparent bg-transparent p-1.5 outline-none transition-colors hover:bg-accent'
export const overlayClassName = 'w-[16.125rem] rounded-md border border-border bg-popover shadow-floating'
export const activeDropClassName = 'border-primary/40 bg-primary/5 ring-2 ring-(--ring-soft)'
export const thumbnailClassName = 'relative aspect-[4/3] overflow-hidden rounded-md border border-border bg-muted'
export const uploadCardClassName = 'group grid w-full min-w-0 rounded-md border border-dashed border-border bg-muted/50 p-1.5 text-left outline-none transition-colors hover:border-input hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none disabled:cursor-not-allowed disabled:text-foreground-quaternary'
export const uploadDropZoneClassName = 'grid min-h-40 cursor-pointer place-items-center rounded-md border border-dashed border-border bg-muted/50 p-5 text-center outline-none transition-colors hover:border-input hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none'
export const uploadDropZoneActiveClassName = 'border-primary bg-primary/5'
export const iconButtonClassName = 'size-7 rounded-md text-muted-foreground opacity-0 transition hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100'
export const dialogInputClassName = 'h-8'
