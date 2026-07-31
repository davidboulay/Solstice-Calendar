import { openUrl } from "@tauri-apps/plugin-opener"
import { useEffect, useRef, useState, type MouseEvent } from "react"

import { InputGroup, InputGroupTextarea } from "@/components/ui/input-group"

import { sanitizeEventHtml } from "@/lib/event-html"
import { normalizeConferenceUrl } from "@/lib/meeting-links"
import { cn } from "@/lib/utils"

import { BulletListIcon, ClearFormatIcon, LinkIcon, NumberedListIcon } from "@/icons/format"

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
 * A `contenteditable` with the same toolbar Google Calendar offers — bold,
 * italic, underline, the two list kinds, a link and clear-formatting. The
 * keyboard shortcuts work regardless, but nothing about them is discoverable,
 * which is why the buttons are there.
 *
 * The result of every keystroke and command is run back through the sanitizer,
 * so what leaves here is the same restricted subset the read view accepts, and a
 * paste from a web page can't smuggle in a script, a style, or a tracking
 * pixel.
 */
function RichNotes({ value, onChange }: { value: string; onChange: (notes: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  // The link row is only open while a URL is being typed.
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkUrl, setLinkUrl] = useState("")
  // The selection at the moment the link button was pressed: focusing the URL
  // field moves the caret out of the editor, so the range has to be kept.
  const savedRange = useRef<Range | null>(null)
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

  /** Run an editing command on the current selection, keeping focus. */
  const exec = (command: string, arg?: string) => {
    const el = ref.current
    if (!el) return
    el.focus()
    // execCommand is deprecated but it is still what every engine implements
    // for contenteditable, and WebKitGTK emits plain tags for it (verified:
    // styleWithCSS is false, so bold gives <b>, not a styled span).
    document.execCommand(command, false, arg)
    emitFromDom()
  }

  const emitFromDom = () => {
    const el = ref.current
    if (!el) return
    // linkify off: turning what you're typing into a link moves the caret.
    const clean = sanitizeEventHtml(el.innerHTML, { linkify: false })
    const html = clean?.html ?? el.textContent ?? ""
    emitted.current = html
    onChange(html)
  }

  const openLinkRow = () => {
    const sel = window.getSelection()
    savedRange.current = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null
    // Offer the selected text when it already looks like a URL.
    const selected = savedRange.current?.toString().trim() ?? ""
    setLinkUrl(normalizeConferenceUrl(selected) ?? "")
    setLinkOpen(true)
  }

  const applyLink = () => {
    const href = normalizeConferenceUrl(linkUrl)
    setLinkOpen(false)
    setLinkUrl("")
    if (!href) return
    const el = ref.current
    if (!el) return
    el.focus()
    const sel = window.getSelection()
    if (savedRange.current && sel) {
      sel.removeAllRanges()
      sel.addRange(savedRange.current)
    }
    // No selection to wrap: insert the URL as its own link.
    if (sel?.isCollapsed) document.execCommand("insertText", false, href)
    const range = sel?.rangeCount ? sel.getRangeAt(0) : null
    if (range && range.collapsed) {
      // insertText left the caret after the text — select it back.
      range.setStart(range.startContainer, Math.max(0, range.startOffset - href.length))
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
    document.execCommand("createLink", false, href)
    emitFromDom()
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-0.5 px-1">
        <ToolButton label="Bold" onPress={() => exec("bold")}>
          <span className="font-semibold">B</span>
        </ToolButton>
        <ToolButton label="Italic" onPress={() => exec("italic")}>
          <span className="italic font-serif">I</span>
        </ToolButton>
        <ToolButton label="Underline" onPress={() => exec("underline")}>
          <span className="underline">U</span>
        </ToolButton>
        <span className="mx-1 h-4 w-px bg-divider" />
        <ToolButton label="Numbered list" onPress={() => exec("insertOrderedList")}>
          <NumberedListIcon className="size-4" />
        </ToolButton>
        <ToolButton label="Bulleted list" onPress={() => exec("insertUnorderedList")}>
          <BulletListIcon className="size-4" />
        </ToolButton>
        <span className="mx-1 h-4 w-px bg-divider" />
        <ToolButton label="Insert link" onPress={openLinkRow}>
          <LinkIcon className="size-4" />
        </ToolButton>
        <ToolButton label="Clear formatting" onPress={() => exec("removeFormat")}>
          <ClearFormatIcon className="size-4" />
        </ToolButton>
      </div>

      {linkOpen && (
        <div className="flex items-center gap-1.5 px-1">
          <input
            autoFocus
            type="url"
            placeholder="Paste or type a link"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                applyLink()
              }
              if (e.key === "Escape") {
                e.preventDefault()
                setLinkOpen(false)
              }
            }}
            className="h-7 grow rounded-md border border-input bg-transparent px-2 text-sm outline-none"
          />
          <button
            type="button"
            onClick={applyLink}
            className="h-7 shrink-0 cursor-pointer rounded-md bg-primary px-2 text-xs font-medium text-primary-foreground"
          >
            Add
          </button>
        </div>
      )}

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
        onInput={emitFromDom}
        // Ctrl/Cmd-click opens a link in your own notes; a plain click is the caret.
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey) openLinkExternally(e)
        }}
      />
    </div>
  )
}

/**
 * A toolbar button. `onMouseDown` is what does the work, prevented: a click
 * would blur the editor and drop the selection before the command could run.
 */
function ToolButton({
  label,
  onPress,
  children,
}: {
  label: string
  onPress: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onMouseDown={(e) => {
        e.preventDefault()
        onPress()
      }}
      className="flex size-7 cursor-pointer items-center justify-center rounded-md text-[13px] text-muted-foreground hover:bg-hover hover:text-foreground"
    >
      {children}
    </button>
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
