import { Kbd, KbdGroup } from "@/components/ui/kbd"

import { SearchIcon } from "@/icons/search"

import { openCommandPalette } from "./CommandPalette"

/** The toolbar's search field: a button that opens the search window in the
 * middle of the screen (the same as Ctrl K). Narrow toolbars keep the icon. */
export function SearchTrigger() {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label="Search or create (Ctrl K)"
      onClick={openCommandPalette}
      className="flex h-9 w-[220px] shrink-0 items-center gap-2 rounded-[10px] bg-secondary px-2.5 text-sm text-muted-foreground shadow-button-border cursor-pointer transition-colors hover:bg-secondary-hover @min-[1200px]:w-[260px] @max-[1000px]:w-9 @max-[1000px]:justify-center @max-[1000px]:px-0"
    >
      <SearchIcon className="size-4 shrink-0" />
      <span className="grow truncate text-left @max-[1000px]:hidden">Search or create…</span>
      <KbdGroup className="@max-[1000px]:hidden">
        <Kbd>Ctrl</Kbd>
        <Kbd>K</Kbd>
      </KbdGroup>
    </button>
  )
}
