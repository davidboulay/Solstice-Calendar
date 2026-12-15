import * as React from "react"

import { cn } from "@/lib/utils"

function KbdGroup({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  )
}

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        // A small key cap: page-colored, a hairline border and a heavier
        // bottom edge so it reads as a key, not a tag.
        "bg-background text-muted-foreground pointer-events-none inline-flex h-[18px] w-fit min-w-[18px] items-center justify-center gap-1 rounded-[5px] border border-divider border-b-2 px-1 font-sans text-[10px] font-semibold leading-none select-none [&_svg:not([class*='size-'])]:size-3",
        className,
      )}
      {...props}
    />
  )
}

export { Kbd, KbdGroup }
