import { openUrl } from "@tauri-apps/plugin-opener"
import { useEffect, useRef, type MouseEvent } from "react"

import { InputGroup, InputGroupTextarea } from "@/components/ui/input-group"

import { sanitizeEventHtml } from "@/lib/event-html"
import { cn } from "@/lib/utils"

/** Shared by the read view and the editor, so both show the same thing. */
const PROSE = cn(
  "text-sm leading-relaxed wrap-anywhere",
  "[&_a]:text-primary [&_a]:underline [&_a]:cursor-pointer",
  "[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5",
  "[&_p]:my-1 [&_b]:font-semibold [&_strong]:font-semibold [&_i]:italic [&_em]:italic",
  "[&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold",
  "[&_blockquote]:border-l-2 [&_blockquote]:border-divider [&_blockquote]:pl-2",
)

/**
 * An event's notes.
 *
 * `rich` chooses between two genuinely different editors, and it has to follow
 * the provider rather than taste:
 *
 *  - Google and Graph store the description as HTML, so notes arrive formatted
 *    and are edited in place with the formatting intact. A textarea over the raw
 *    markup meant one keystroke could turn a colleague's formatted note into
 *    mangled tags on save.
 *  - iCalendar's DESCRIPTION is TEXT (RFC 5545). HTML written there is not
 *    rendered, it is *shown*, so an iCloud note stays a plain textarea —
 *    sending `<div>` into one would put literal tags in Apple Calendar.
 */
export const NotesInput = ({
  value,
  onChange,
  readOnly,
  rich,
}: {
  value?: string | null
  onChange: (notes: string) => void
  readOnly?: boolean
  /** The provider stores HTML (Google, Outlook) — edit it as formatted text. */
  rich?: boolean
}) => {
  const text = value ?? ""

  if (readOnly) {
    if (!text.trim()) return null
    // The same sanitizer as the details panel, so the two can't disagree about
    // what is safe or how it looks. It replaced a second, DOMPurify-based pass
    // that lived only here.
    const clean = sanitizeEventHtml(text)
    if (clean) {
      return (
        <div
          className={cn("px-2 py-1", PROSE, clean.preserveWhitespace && "whitespace-pre-wrap")}
          onClick={openLinkExternally}
          dangerouslySetInnerHTML={{ __html: clean.html }}
        />
      )
    }
    return <div className="px-2 py-1 text-sm leading-relaxed whitespace-pre-wrap">{text}</div>
  }

  if (rich) return <RichNotes value={text} onChange={onChange} />

  return (
    <InputGroup className="flex gap-2">
      <InputGroupTextarea
        placeholder="Notes"
        value={text}
        className="px-2"
        onChange={(e) => onChange(e.target.value)}
      />
    </InputGroup>
  )
}

/**
 * Formatted notes, edited in place.
 *
 * A `contenteditable` rather than a toolbar: the browser already does bold,
 * italic, underline and lists from the keyboard, and the result of every
 * keystroke is run back through the sanitizer — so what leaves here is the same
 * restricted subset the read view accepts, and a paste from a web page can't
 * smuggle in a script, a style, or a tracking pixel.
 */
function RichNotes({ value, onChange }: { value: string; onChange: (notes: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  // What we last emitted. innerHTML is only rewritten when the incoming value
  // differs from this — assigning it on every render would send the caret back
  // to the start on every keystroke.
  const emitted = useRef<string | null>(null)

  useEffect(() => {
    const el = ref.current
    if (!el || value === emitted.current) return
    el.innerHTML = toEditableHtml(value)
    emitted.current = value
  }, [value])

  return (
    <div
      ref={ref}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      aria-label="Notes"
      data-placeholder="Notes"
      className={cn(
        "min-h-control-height rounded-md px-2 py-1 outline-none",
        "border border-transparent hover:border-input focus:bg-input/30",
        // contenteditable has no placeholder of its own.
        "empty:before:text-muted-foreground empty:before:content-[attr(data-placeholder)]",
        PROSE,
      )}
      onInput={() => {
        const el = ref.current
        if (!el) return
        // linkify off: turning what you're typing into a link moves the caret.
        const clean = sanitizeEventHtml(el.innerHTML, { linkify: false })
        const html = clean?.html ?? el.textContent ?? ""
        emitted.current = html
        onChange(html)
      }}
      // Ctrl/Cmd-click opens a link in your own notes; a plain click is the caret.
      onClick={(e) => {
        if (e.ctrlKey || e.metaKey) openLinkExternally(e)
      }}
    />
  )
}

/** Plain text shown in a rich editor: escape it, and keep its line breaks. */
function toEditableHtml(value: string): string {
  const clean = sanitizeEventHtml(value, { linkify: false })
  if (clean) return clean.html
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>")
}

function openLinkExternally(e: MouseEvent<HTMLDivElement>) {
  const anchor = (e.target as HTMLElement).closest?.("a")
  const href = anchor?.getAttribute("href")
  if (!href) return
  e.preventDefault()
  void openUrl(href)
}
