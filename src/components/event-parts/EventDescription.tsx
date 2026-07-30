import { useMemo } from "react"

import { sanitizeEventHtml } from "@/lib/event-html"
import { cn } from "@/lib/utils"

/**
 * An event's notes. Providers store the description as HTML (see
 * `lib/event-html`), so it is sanitized and rendered rather than shown as
 * markup; anything that isn't HTML stays plain text.
 */
export function EventDescription({ description }: { description: string }) {
  const rich = useMemo(() => sanitizeEventHtml(description), [description])

  if (!rich) {
    return (
      <div className="text-[13px] text-muted-foreground whitespace-pre-wrap break-words">
        {description}
      </div>
    )
  }

  return (
    <div
      className={cn(
        "text-[13px] text-muted-foreground break-words",
        rich.preserveWhitespace && "whitespace-pre-wrap",
        // The sanitizer strips every class and style, so the markup carries no
        // formatting of its own — all of it comes from here.
        "[&_a]:underline [&_a]:decoration-dotted [&_a]:cursor-pointer [&_a:hover]:text-foreground",
        "[&_b]:font-semibold [&_strong]:font-semibold [&_i]:italic [&_em]:italic",
        "[&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-4 [&_ol]:pl-4 [&_li]:my-0.5",
        "[&_p]:my-1.5 [&_blockquote]:border-l-2 [&_blockquote]:border-divider [&_blockquote]:pl-2",
        "[&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold",
        "[&_pre]:whitespace-pre-wrap [&_code]:text-[12px]",
        "[&_hr]:my-2 [&_hr]:border-divider [&_td]:pr-3 [&_th]:pr-3 [&_th]:text-left",
      )}
      // Links must not navigate the app's own webview away from the calendar,
      // so every click is intercepted and handed to the desktop browser.
      // onAuxClick too: a middle click is also a navigation.
      onClick={openExternally}
      onAuxClick={openExternally}
      dangerouslySetInnerHTML={{ __html: rich.html }}
    />
  )
}

function openExternally(e: React.MouseEvent<HTMLDivElement>) {
  const anchor = (e.target as HTMLElement | null)?.closest?.("a")
  const href = anchor?.getAttribute("href")
  if (!href) return
  e.preventDefault()
  e.stopPropagation()
  void import("@tauri-apps/plugin-opener").then((m) => m.openUrl(href))
}
